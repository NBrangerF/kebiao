// Read-only tools over the 2025 standards for AI clients: the MCP server (/mcp) and the 扣子 / 元器 plugin
// endpoints (/api/v1/plugin/*) both call these, so an assistant gets the same answer either way.
// Every answer carries the code, the 课标原文 and a link back to kebiao.org.
import type { FileCurriculumRepository, FileTextbookRepository } from '../../../packages/curriculum-core/src/index.js'
import { SOURCE_LABEL, V2_CODE, type LessonAlignRow, type V2Standard, type V2Store, type V2Subject } from './v2-store.js'
import { findChecks, presentUrl, publicCheck, type CheckStore } from './checks.js'
import { checkObjectives, splitObjectives, type CheckPoint, type ObjectivesCheckResult } from './objectives-check.js'
import { redactSensitiveText } from './ai-privacy.js'

export const SITE = 'https://www.kebiao.org'

export interface ToolContext {
    repository: FileCurriculumRepository
    textbookRepository: FileTextbookRepository
    v2: V2Store
    checks?: CheckStore
    /** Spends one call of the caller's per-minute AI budget; false when none is left. Set for each request. */
    aiBudget?: () => boolean
}

type JsonSchema = Record<string, unknown>
export interface KebiaoTool {
    name: string
    title: string
    description: string
    inputSchema: JsonSchema
    /** The tool sends what it is given to the AI model, so it is neither idempotent nor closed-world. */
    callsAi?: boolean
    run(args: Record<string, unknown>, ctx: ToolContext): Promise<{ text: string, data: unknown }>
}

// A caller error (unknown subject, missing code): the message is shown to the assistant as is.
export class ToolInputError extends Error {}
// The tool could not answer this time (the AI did not finish, or the minute's AI budget is spent). The message is
// shown to the assistant as is; the plugin API answers with `status`.
export class ToolBusyError extends Error {
    constructor(message: string, readonly status: 429 | 503 = 503) { super(message) }
}

const SUBJECT_ALIASES: Record<string, string> = {
    道法: 'morality_law', 道德与法治: 'morality_law', 思品: 'morality_law', 信息技术: 'it', 信息科技: 'it', 信息: 'it',
    体育: 'pe', 体育与健康: 'pe', 生物: 'biology', 生物学: 'biology', 美术: 'arts', 音乐: 'arts', 舞蹈: 'arts', 戏剧: 'arts', 影视: 'arts'
}
const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const standardUrl = (code: string, anchor?: string | null) => `${SITE}/standards/${code}${anchor ? `#${anchor}` : ''}`
const pagesNote = (pages?: number[]) => (pages?.length ? `课标第 ${pages.join('、')} 页` : '')
const stageLabel = (standard: V2Standard, subject: V2Subject) => subject.stages.find(st => st.stage_code === standard.stage_code)?.label || `${standard.stage} 年级`

async function subjectSlug(input: unknown, ctx: ToolContext, required = true): Promise<string | null> {
    const raw = str(input)
    if (!raw) {
        if (required) throw new ToolInputError('请提供学科，例如「数学」或 math。')
        return null
    }
    const subjects = (await ctx.v2.manifest())?.subjects || []
    const hit = subjects.find(s => s.subject_slug === raw.toLowerCase() || s.subject === raw)
        || subjects.find(s => s.subject_slug === SUBJECT_ALIASES[raw])
        || subjects.find(s => raw.includes(s.subject))
    if (!hit) throw new ToolInputError(`没有这门学科：${raw}。可用：${subjects.map(s => s.subject).join('、')}。`)
    return hit.subject_slug
}

// 「第3学段」「水平 2」「2级」 → 「第三学段」「水平二」「二级」, the way the 课标 writes them
const stageWords = (input: unknown) => (typeof input === 'number' ? String(input) : str(input)).normalize('NFKC').replace(/(第|水平)\s*([1-4])(?!\d)|(?<!\d)([1-3])\s*(?=级)/gu, (_all, lead, n, level) => `${lead || ''}${'一二三四'[Number(n || level) - 1]}`)

// "3-4" / "三四年级" / "五年级" / "第二学段" / "水平三" / "初中" / "7–9" → the grade a stage must contain
function gradeOf(input: unknown): number | null {
    const raw = stageWords(input)
    if (!raw) return null
    if (/初中|初[一二三]/u.test(raw)) return /初二/u.test(raw) ? 8 : /初三/u.test(raw) ? 9 : 7
    const ordinal = raw.match(/第([一二三四])学段|水平([一二三四])/u)
    if (ordinal) return [1, 3, 5, 7][(CN_NUM[ordinal[1] || ordinal[2]] || 1) - 1]
    // 「一级」「二级」「三级」 are 英语's own 学段: 3–4, 5–6 and 7–9 年级
    const level = raw.match(/([一二三])级/u)
    if (level) return [3, 5, 7][CN_NUM[level[1]] - 1]
    // one digit standing alone: 「3-4」 is 3, and 「10」 or 「2022」 is no grade here
    const digit = raw.match(/(?<!\d)[1-9](?!\d)/u)
    if (digit) return Number(digit[0])
    const cn = raw.match(/[一二三四五六七八九]/u)
    return cn ? CN_NUM[cn[0]] : null
}
// 艺术 is five subjects under one 课标, told apart by the third part of a code (AR-S2-MU-01): 「音乐」 asked for must not
// bring 美术 standards. One branch named in the subject, or else in the words searched, is the branch meant.
const ARTS_BRANCHES: Array<[RegExp, string]> = [[/音乐|唱游/u, 'MU'], [/美术|造型/u, 'VA'], [/舞蹈/u, 'DA'], [/戏剧|戏曲/u, 'DR'], [/影视|数字媒体艺术/u, 'FM']]
function artsBranch(...asked: string[]) {
    for (const text of asked) {
        const named = ARTS_BRANCHES.filter(([words]) => words.test(text))
        if (named.length === 1) return named[0][1]
    }
    return null
}
const inBranch = (code: string, branch: string | null) => !branch || !code.startsWith('AR-') || code.split('-')[2] === branch

const AI_TOOL_CALLS_PER_MINUTE = 20
const aiCalls = { minute: 0, count: 0 }
// One tool call should answer inside 30 s (what WorkBuddy asks of a connector). The model finishes a 目标体检 in 4–12 s
// and about one call in six hangs for 25–45 s (measured 2026-12), so a call still open at 15 s is dropped and sent once
// more with what is left of 25 s. The 25 s are the whole tool call's, counted from `started` (performance.now() when
// the tool began), so the answer is on its way inside 26 s; with too little left, the check is not sent again.
export async function checkWithinBudget(run: (timeoutMs: number) => Promise<ObjectivesCheckResult>, { firstMs = 15000, totalMs = 25000, minMs = 3000, started = performance.now() } = {}): Promise<ObjectivesCheckResult | null> {
    const left = () => Math.round(totalMs - (performance.now() - started))
    // nothing is sent with the time already spent
    if (left() < minMs) return null
    const first = await run(Math.min(firstMs, left()))
    if (first.output || first.status !== 'timeout' || left() < minMs) return first
    return run(left())
}
const BAND_OF_GRADE = (grade: number) => (grade <= 2 ? 'H1' : grade <= 4 ? 'H2' : grade <= 6 ? 'H3' : 'H4')

// A 学段 named the way the subject names it (艺术「第三学段」 is 6–7 年级, 英语「二级」 is 5–6) is that 学段, whatever
// grade the same words would mean in another subject.
function namedStage(subject: V2Subject, input: unknown) {
    const raw = stageWords(input).replace(/\s+/gu, '')
    if (!raw) return null
    return subject.stages.find(st => {
        const name = st.label.split('（')[0]
        return /学段|水平|级$/u.test(name) && raw.includes(name)
    }) || null
}

// kebiao holds 义务教育 only. 「高一」 would otherwise be read as 一年级 and 「高中物理」 answered with 初中 standards.
// 高中 is also written 「高1」, 「10年级」–「12年级」, or by an edition only 高中 has (人教A版).
// 「高一」 leading its words is the grade (「高一函数的单调性」) unless a measure or 「高二氧化碳」 follows.
const SENIOR = /(?<!初)高中|高考|(?<![提身升增最更较很])高\s*[一二三1-3](?=$|\s|年级|[上下]|学期|[语数英物化生政史地]|必修|的)|(?<![\u4e00-\u9fa5])高[一二三1-3](?![氧些点倍层米百千万个度%\d.])|(?<!\d)1[0-2]\s*(?:年级|[上下]册)|十[一二]?年级|^1[0-2]$|(?:选择性)?必修\s*[一二三四五1-5第]|(?:人教|人民教育出版社)\s*[AB]\s*版/iu
// Words that also name 义务教育 are a question about it: 「找初中的函数课标，用于初中和高中衔接」.
const COMPULSORY = /小学|初中|初[一二三]|义务教育|(?<![\d十高])[1-9一二三四五六七八九]\s*年级/u
function refuseSenior(...asked: unknown[]) {
    const senior = (value: unknown) => {
        const text = (typeof value === 'number' ? `${value}年级` : str(value)).normalize('NFKC')
        // 「高 一年级」 is not 一年级
        return SENIOR.test(text) && !COMPULSORY.test(text.replace(/高\s*[一二三1-3]\s*年级/gu, ''))
    }
    if (asked.some(senior)) throw new ToolInputError('kebiao 只收录义务教育（1–9 年级）的课程标准和教材，没有高中的，所以查不到；这里不会拿小学或初中的条目代替。要查义务教育阶段的相关内容，请去掉高中的说法再查。')
}

function stageOf(subject: V2Subject, input: unknown) {
    const named = namedStage(subject, input)
    if (named) return named
    const grade = gradeOf(input)
    if (grade === null) return null
    const stage = subject.stages.find(st => st.grades.includes(grade))
    if (!stage) throw new ToolInputError(`${subject.subject}没有包含 ${grade} 年级的学段。可用：${subject.stages.map(st => st.label).join('、')}。`)
    return stage
}

function briefStandard(standard: V2Standard, subject: V2Subject) {
    return {
        code: standard.code,
        name: standard.level2,
        subject: subject.subject,
        stage: stageLabel(standard, subject),
        level1: standard.level1,
        statement: standard.statement,
        statement_source: standard.statement_source === 'official' ? '课标原文' : 'kebiao 整理（用课标原词概括）',
        indicator_count: standard.indicators.length,
        url: standardUrl(standard.code)
    }
}

// The 要点 that holds most of the matched words, for the search answer.
function bestIndicator(standard: V2Standard, terms: string[]) {
    let best: { code: string, text: string, pages?: number[], hits: number } | null = null
    for (const item of standard.indicators) {
        const hits = terms.filter(term => item.text.includes(term)).length
        if (hits && (!best || hits > best.hits)) best = { code: item.code, text: item.text, pages: item.pages, hits }
    }
    return best ? { code: best.code, text: best.text, page: pagesNote(best.pages), url: standardUrl(standard.code, best.code) } : null
}

// 「ma-s3-na-01.3」「ＭＡ－Ｓ３－ＮＡ－０１」 → MA-S3-NA-01.3
const normCode = (value: unknown) => str(value).normalize('NFKC').toUpperCase().replace(/\s+/gu, '').replace(/[–—－]/gu, '-').replace(/[。．]/gu, '.')
// An unknown code gets the real codes nearby, so the assistant copies one instead of guessing again.
async function codeHint(asked: string, ctx: ToolContext) {
    const tail = '编码请从 search_standards 或 find_textbook_chapter 的结果里复制，不要自己拼。'
    const [prefix, stage, domain] = asked.split('-')
    const entry = (await ctx.v2.manifest())?.subjects.find(item => item.prefix === prefix)
    const subject = entry ? await ctx.v2.subject(entry.subject_slug) : null
    if (!entry || !subject) return `没有这个编码：${asked}。${tail}`
    const inStage = subject.standards.filter(item => !/^S\d$/u.test(stage || '') || item.code.split('-')[1] === stage)
    const inDomain = inStage.filter(item => !domain || item.code.split('-')[2] === domain.replace(/\..*$/u, ''))
    const near = (inDomain.length ? inDomain : inStage).slice(0, 8)
    return `没有这个编码：${asked}。${entry.subject}${/^S\d$/u.test(stage || '') ? `第 ${stage.slice(1)} 学段` : ''}的标准有：${near.map(item => `${item.code} ${item.level2}`).join('；')}${(inDomain.length ? inDomain : inStage).length > near.length ? ' 等' : ''}。${tail}`
}

// A lesson's quote was read from the textbook's own page, or from what the 国家平台 publishes for the lesson, or is only
// the lesson's title: the answer says which, so an assistant does not call a platform lesson design 「教材原话」.
const quoteLine = (quote: string, source: string, page: number | null) => (source === 'book'
    ? `教材里写着“${quote}”（${SOURCE_LABEL(source, page)}）`
    : source === 'title' ? `依据课题“${quote}”（没有读到课文，只看了课题）` : `${SOURCE_LABEL(source, page)}里写着“${quote}”（不是教材原文）`)

const SOURCE_NOTE = '要点逐字取自《义务教育课程标准（2022年版2025年修订）》；修订版文本取自凤溪中学转载的日常修订版，以官方出版物为准。'

// How teachers name a lesson: 「人教版 八年级上册 光的反射」「统编版四年级上册《观潮》」「五下 分数的基本性质」.
// The edition, grade, volume and subject become filters; what is left is the title.
const PUBLISHERS: Array<[string, string]> = [
    ['人教版?|人民教育出版社|PEP', '人教版'], ['统编版?|部编版?', '统编版'], ['北师大?版?|北京师范大学出版社', '北师大版'], ['苏教版?|江苏(?:凤凰)?教育出版社', '苏教版'],
    ['冀教版?|河北教育出版社', '冀教版'], ['青岛版?|青岛出版社', '青岛版'], ['华东师大版?|华师大?版|华东师范大学出版社', '华东师大版'], ['外研社?版?|外语教学与研究出版社|FLTRP', '外研版'], ['教科版?|教育科学出版社', '教科版'], ['人美版?|人民美术出版社', '人美版'], ['人音版?|人民音乐出版社', '人音版']
]
export const publisherOf = (text: string) => PUBLISHERS.find(([pattern]) => new RegExp(pattern, 'iu').test(text))?.[1] || null
// Editions teachers name that kebiao does not hold. They are read as an edition all the same, so the answer can say
// kebiao has no such book instead of passing another edition's lesson off as it. 「版」 has to follow: 「北京的春节」 is a title.
const OTHER_EDITIONS = '沪教|沪科|沪粤|浙教|浙科|译林|牛津|鲁教|鲁科|鲁人|湘教|湘少|湘艺|湘美|粤教|粤人|科粤|仁爱|西师大?|北京|冀人|冀少|闽教|川教|苏科|苏少|苏人|接力|陕旅|辽师大?|重大|科普|晋教|中图|鄂教'
// A publisher written out in full that is none of PUBLISHERS (「湖南教育出版社」) is an edition kebiao does not hold. The
// name starts where the Han characters start, or at a province when it is run together with the title.
const PROVINCES = '北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|广西|海南|四川|贵州|云南|陕西|甘肃|青海|内蒙古|宁夏|新疆|西藏'
const OTHER_PUBLISHER = `(?:(?<![\\u4e00-\\u9fa5])[\\u4e00-\\u9fa5]{2,10}?|(?:${PROVINCES})[\\u4e00-\\u9fa5]{0,8}?)出版社`
// the edition as kebiao names it, or as the teacher wrote it when kebiao does not hold it
const editionOf = (text: string) => publisherOf(text) || text.match(new RegExp(`(?:${OTHER_EDITIONS})版`, 'u'))?.[0] || (text.endsWith('出版社') ? text.slice(0, 16) : `${text.replace(/版$/u, '').slice(0, 12)}版`)
const holdsEdition = (publisher: string) => PUBLISHERS.some(([, label]) => label === publisher)
const notHeld = (publisher: string | null) => (publisher && !holdsEdition(publisher) ? `kebiao 没有收录${publisher}${publisher.endsWith('版') ? '' : '的'}教材。` : '')
const GRADE_CN = '一二三四五六七八九'
const gradeNumber = (g: string) => (/\d/u.test(g) ? Number(g) : GRADE_CN.indexOf(g) + 1)
const volumeOf = (v: string) => (v.startsWith('上') ? '上册' : v.startsWith('下') ? '下册' : '全一册')
// lesson numbering a teacher leaves out: 「第2节」「24 」「3.」「一、」「课题1」「☆」, and 「（第一课时）」
const TITLE_PREFIX = /^(?:第[一二三四五六七八九十百零\d]+\s*(?:单元|章|节|课时|课)|课题\s*\d+|[一二三四五六七八九十]+\s*[、.．]|\d+(?:\.\d+)*(?:\s+|\s*[.、．]\s*)|[☆★*＊]+)\s*/u
export function normTitle(title: string) {
    let t = title.normalize('NFKC').trim()
    for (let i = 0; i < 3; i += 1) t = t.replace(TITLE_PREFIX, '')
    t = t.replace(/[（(]\s*第?[一二三四五六七八九十\d]+\s*课时\s*[)）]$/u, '')
    return t.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}
// 100 = same title; less for a title that contains the words asked, or is contained in them
function titleScore(title: string, asked: string) {
    const t = normTitle(title)
    if (!t || !asked) return 0
    if (t === asked) return 100
    if (asked.length >= 2 && t.includes(asked)) return 60 + Math.round(20 * asked.length / t.length)
    if (t.length >= 2 && asked.includes(t) && t.length / asked.length >= 0.34) return 40 + Math.round(20 * t.length / asked.length)
    return 0
}

export type LessonQuery = { publisher: string | null, grade: number | null, volume: string | null, subject: string | null, title: string, label: string, alt?: string }
export function parseLessonQuery(raw: string, subjectWords: string[]): LessonQuery {
    const q: LessonQuery = { publisher: null, grade: null, volume: null, subject: null, title: '', label: '' }
    let s = raw.normalize('NFKC').replace(/[（(]?\s*第?[一二三四五六七八九十\d]+\s*课时\s*[)）]?/gu, ' ')
        .replace(/(?:主要)?(?:对应|涉及|依据|是)?(?:哪[几些]?条?|什么)?(?:的)?(?:课标|课程标准)[\s\S]*$/u, ' ')
        .replace(/(?:的)?(?:教案|教学设计|说课稿|课件)$/u, ' ')
    const tokens: Array<[string, (m: RegExpMatchArray) => void, string?]> = [
        [`(?<!\\d)([1-9]|[${GRADE_CN}])\\s*年级\\s*(上册|下册|全一册|上|下)?`, m => { q.grade = gradeNumber(m[1]); if (m[2]) q.volume = volumeOf(m[2]) }],
        ['初([一二三])\\s*(上册|下册|上|下)?', m => { q.grade = 6 + gradeNumber(m[1]); if (m[2]) q.volume = volumeOf(m[2]) }],
        [`(?<!\\d)([1-9]|[${GRADE_CN}])\\s*(上册|下册|上|下)(?=$|[\\s《册])`, m => { q.grade = gradeNumber(m[1]); q.volume = volumeOf(m[2]) }],
        ['(上册|下册|全一册)', m => { q.volume = volumeOf(m[1]) }],
        ...PUBLISHERS.map(([pattern, label]) => [`(?:${pattern})`, () => { q.publisher = label }] as [string, (m: RegExpMatchArray) => void]),
        [`((?:${OTHER_EDITIONS})版)`, m => { q.publisher = m[1] }],
        [`(${OTHER_PUBLISHER})`, m => { q.publisher ||= m[1] }],
        // a subject word counts only when it stands apart from the title: 「数学 五年级」, not 「数学广角」
        ...[...subjectWords].sort((a, b) => b.length - a.length).map(word => [`${word}(?=$|[\\s,，、·:：/|《]|[1-9${GRADE_CN}]\\s*(?:年级|上|下)|初[一二三]|上册|下册|全一册|${PUBLISHERS.map(([p]) => p).join('|')})`, () => { q.subject = word }, `(?<=^|[\\s,，、·:：/|》]|年级|上册|下册|全一册|版)${word}`] as [string, (m: RegExpMatchArray) => void, string?])
    ]
    // book words sit before or after the title: peel them off both ends
    const SEP = '[\\s,，、·:：/|\\-—]*'
    for (const edge of ['start', 'end'] as const) {
        for (let guard = 0; guard < 8; guard += 1) {
            s = s.trim()
            const hit = tokens.map(([source, apply, endSource]) => [s.match(new RegExp(edge === 'start' ? `^${SEP}(?:${source})${SEP}` : `${SEP}(?:${endSource || source})${SEP}$`, 'iu')), apply] as const).find(([m]) => m)
            if (!hit) break
            hit[1](hit[0]!)
            s = edge === 'start' ? s.slice(hit[0]![0].length) : s.slice(0, s.length - hit[0]![0].length)
        }
    }
    q.title = s.trim()
    // 《title》 is the title, and so is a quoted “title”: the rest only says which book, wherever it stands. Quote marks can
    // also sit inside a longer title (「“贝”的故事」「《西游记》中的乘法口诀」), so the words around them are kept as a second
    // reading, and are the only one when a single character is quoted.
    const quoted = s.match(/[《〈]([^》〉]+)[》〉]/u) || s.match(/[「“"]([^」”"]+)[」”"]/u)
    if (quoted && normTitle(quoted[1]).length >= 2) {
        const whole = normTitle(q.title)
        q.title = quoted[1]
        const rest = s.replace(quoted[0], ' ')
        for (const [source, apply] of tokens) {
            const m = rest.match(new RegExp(source, 'iu'))
            if (m) apply(m)
        }
        if (whole !== normTitle(q.title)) q.alt = whole
    }
    // label: the title as the teacher wrote it; title: the form compared with lesson titles
    q.label = q.title.trim()
    q.title = normTitle(q.title)
    return q
}

// The 要点 a teacher's objectives are checked against: the codes given, or the lesson's own 要点 (found by its title
// in the lessons kebiao read one by one), topped up by a search limited to the grade asked for.
export async function objectiveCheckPoints(input: { objectives: string[], slug: string, grade: number | null, topic: string, codes?: unknown }, ctx: ToolContext) {
    // the 要点 to check against: the codes given, or else the standards the topic (or the objectives) find
    const given: string[] = (Array.isArray(input.codes) ? input.codes : []).map(code => str(code).slice(0, 24)).filter(code => V2_CODE.test(code)).slice(0, 6)
    const taught: string[] = given.filter(code => /\.\d+$/u.test(code))
    // a lesson title is looked up in the lessons kebiao read one by one: its 主要在教 要点 are what it should teach
    if (!given.length && input.topic.length >= 2) {
        const index = await ctx.v2.textbookChapters()
        const alignment = await ctx.v2.lessonAlignment()
        const name = input.topic.replace(/\s+/gu, '')
        const hit = alignment.lessons.find(([edition, , , title]) => {
            const book = index.books[edition] || alignment.platform_books?.[edition]
            if (book && ((['art', 'music'].includes(book[1]) ? 'arts' : book[1]) !== input.slug || (input.grade && book[2] !== input.grade))) return false
            return title.replace(/\s+/gu, '').includes(name)
        })
        for (const [code, relation] of hit?.[6] || []) if (relation === 'T' || given.length < 4) given.push(code)
        taught.push(...(hit?.[6] || []).filter(match => match[1] === 'T').map(match => match[0]))
    }
    const searched = given.length >= 3 ? [] : (await ctx.repository.smartSearchStandards({ query: (given.length ? input.objectives.join('；') : input.topic || input.objectives.join('；')).slice(0, 300), subjects: [input.slug], ...(input.grade ? { grade_bands: [BAND_OF_GRADE(input.grade)] } : {}), limit: given.length ? 2 : 4 })).results.map(r => r.code)
    // the search ranks by words, so the grade asked for is enforced here: 五年级「通分」 must not pull in 初中 分式
    const inGrade = []
    for (const code of searched) {
        const found = await ctx.v2.find(code)
        const stage = found?.subject.stages.find(st => st.stage_code === found.standard.stage_code)
        if (found && (!input.grade || !stage || stage.grades.includes(input.grade))) inGrade.push(code)
    }
    const lessonCodes = given.concat(inGrade)
    const standardCodes = [...new Set(lessonCodes.map(code => code.replace(/\.\d+$/u, '')))]
    const points: CheckPoint[] = []
    for (const code of standardCodes) {
        const found = await ctx.v2.find(code)
        if (!found) continue
        // as on the web route: a 「不包括……」 can sit in the 学业要求 or 教学提示 rather than the 要点 (数学 1–6 年级)
        const limits = [...(found.standard.requirements || []), ...(found.standard.guidance || [])].map(item => String(item?.text || '')).filter(Boolean)
        for (const item of found.standard.indicators || []) {
            if (!lessonCodes.some(c => c.startsWith(`${found.standard.code}.`)) || lessonCodes.includes(item.code)) points.push({ code: item.code, text: String(item.text || ''), header: `${found.standard.level2} · ${stageLabel(found.standard, found.subject)}`, limits })
        }
    }
    return { points, taught }
}

export const KEBIAO_TOOLS: KebiaoTool[] = [
    {
        name: 'list_subjects',
        title: '列出学科',
        description: '列出 kebiao 收录的义务教育课程标准学科（14 门，2022年版2025年修订）、各学科的学段和标准、要点条数。List the subjects, their stages and counts.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        async run(_args, ctx) {
            const manifest = await ctx.v2.manifest()
            if (!manifest) throw new ToolInputError('课标数据暂不可用。')
            const subjects = manifest.subjects.map(s => ({ subject_slug: s.subject_slug, subject: s.subject, standard_count: s.standard_count, indicator_count: s.indicator_count, stages: s.stages.map(st => st.label) }))
            return {
                data: { source: manifest.source_version, subjects },
                text: [`${manifest.source_version}，共 ${manifest.totals.subjects} 门学科、${manifest.totals.standards} 条标准、${manifest.totals.indicators} 条要点。`, ...subjects.map(s => `- ${s.subject}（${s.subject_slug}）：${s.standard_count} 条标准、${s.indicator_count} 条要点；${s.stages.join('，')}`)].join('\n')
            }
        }
    },
    {
        name: 'search_standards',
        title: '检索课标',
        description: '老师说的是教学内容或主题时用它：用一句话检索义务教育课程标准（2025 修订版），返回最相关的标准、命中的要点原文、页码和链接，可按学科、学段筛选。例如「三年级科学里讲植物生长的课标」「初中物理 浮力」。老师说的是教材里的某一课时，改用 find_textbook_chapter。结果里的编码可以直接传给 get_standard 取全部要点。Search the standards by topic.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: '要找的教学内容或主题，用中文，例如「分数的大小比较」「辛亥革命」' },
                subject: { type: 'string', description: '学科，可选，例如「数学」或 math' },
                stage: { type: 'string', description: '学段或年级，可选，例如「五年级」「3-4」「初中」「第二学段」，或学科自己的叫法：英语「二级」、体育「水平三」' },
                limit: { type: 'integer', minimum: 1, maximum: 10, description: '返回条数，默认 5' }
            },
            required: ['query'],
            additionalProperties: false
        },
        async run(args, ctx) {
            // the same 500-character cap as POST /standards/semantic-search
            const query = str(args.query).slice(0, 500)
            if (query.length < 2) throw new ToolInputError('请给出至少两个字的检索内容。')
            refuseSenior(query, args.subject, args.stage)
            const slug = await subjectSlug(args.subject, ctx, false)
            // 「五年级 音乐 欣赏」: a grade in the words counts like the stage argument
            const gradeWords = /([1-9一二三四五六七八九])\s*年级(?:上册|下册|上|下)?/u
            // a 学段 named in the subject's own words (艺术「第三学段」, 英语「二级」) is searched as that 学段's grades
            const named = slug ? namedStage((await ctx.v2.subject(slug))!, args.stage) : null
            const stage = stageWords(args.stage)
            // 「第三学段（6–7 年级）」 copied from an answer is the 学段, not the grade its label ends with
            const exact = named ? null : gradeWords.test(stage) || /^[1-9]$/u.test(stage) ? gradeOf(stage) : gradeOf(query.match(gradeWords)?.[0])
            const grade = named?.grades[0] || gradeOf(args.stage) || exact
            const bands = named ? [...new Set(named.grades.map(BAND_OF_GRADE))] : grade ? [BAND_OF_GRADE(grade)] : []
            const branch = artsBranch(str(args.subject), query)
            const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 10)
            const response = await ctx.repository.smartSearchStandards({ query, ...(slug ? { subjects: [slug] } : {}), ...(bands.length ? { grade_bands: bands } : {}), limit: exact || named || branch ? 30 : limit })
            // a 学段 band is not a grade: 艺术's 第三学段 is 6–7 年级, so 五年级 (band 5–6) must not bring it, and its
            // 3–5 年级 standards must come; with a grade, every result has to include it
            let hits = response.results
            if (exact) {
                const wider = await ctx.repository.smartSearchStandards({ query: query.replace(new RegExp(gradeWords.source, 'gu'), ' ').trim() || query, ...(slug ? { subjects: [slug] } : {}), limit: 30 })
                const seen = new Set()
                hits = [...response.results, ...wider.results].filter(r => !seen.has(r.code) && seen.add(r.code))
            }
            const understood = exact || named ? response.understanding_summary.replace(/(?:小学|初中)\s*\d–\d\s*年级(?:[、，]\s*(?:小学|初中)?\s*\d–\d\s*年级)*/u, named ? named.label : `${exact} 年级`) : response.understanding_summary
            const results = []
            for (const r of hits) {
                if (results.length >= limit) break
                const found = await ctx.v2.find(r.code)
                if (!found) continue
                if (exact && found.standard.grades?.length && !found.standard.grades.includes(exact)) continue
                if (named && found.standard.stage_code !== named.stage_code) continue
                if (!inBranch(found.standard.code, branch)) continue
                results.push({ ...briefStandard(found.standard, found.subject), matched_point: bestIndicator(found.standard, r.matched_concepts), match: r.match_strength === 'direct' ? '直接相关' : '相关' })
            }
            return {
                data: { query, understood, results },
                text: results.length
                    ? [`检索「${query}」：${understood}`, ...results.map((r, k) => `${k + 1}. ${r.code} ${r.name}（${r.subject} · ${r.stage}）\n   标准：${r.statement}${r.matched_point ? `\n   命中要点 ${r.matched_point.code}：${r.matched_point.text}（${r.matched_point.page}）` : ''}\n   ${r.matched_point?.url || r.url}`), SOURCE_NOTE].join('\n')
                    : /\p{Script=Han}/u.test(query)
                        ? `没有找到与「${query}」直接相关的课标条目；可以换个说法，或去掉学科、学段限制。`
                        : `没有找到与「${query}」直接相关的课标条目。kebiao 收录的是课标的中文原文，请用中文检索，例如「分数的大小比较」。`
            }
        }
    },
    {
        name: 'get_standard',
        title: '查看一条标准',
        description: '按编码查看一条课标：标准句（标明是课标原文还是 kebiao 整理）、全部要点原文和页码、学业要求、链接。接受标准编码（MA-S2-NA-02）、要点编码（MA-S2-NA-02.1）和 2022 年版旧编码（MA-D2-AL-005，会说明它并入了哪条新标准）。编码请从其他工具的结果里复制，不要自己拼；编码不存在时，会返回同学科同学段的真实编码供选择。Look up one standard by code.',
        inputSchema: {
            type: 'object',
            properties: { code: { type: 'string', description: '标准、要点或旧编码' } },
            required: ['code'],
            additionalProperties: false
        },
        async run(args, ctx) {
            const asked = normCode(args.code)
            if (!asked) throw new ToolInputError('请提供编码，例如 MA-S2-NA-02。')
            let code = asked
            let movedFrom: string | null = null
            // a 2022 code, or a 2025 code that moved when its standard was split (a 要点, or a whole standard: 科学 2026-12)
            if (!V2_CODE.test(asked) || (!(await ctx.v2.find(asked)) && await ctx.v2.movedTo(asked))) {
                const target = await ctx.v2.movedTo(asked)
                if (!target) throw new ToolInputError(await codeHint(asked, ctx))
                if (!target.startsWith('/standards/')) {
                    return { data: { code: asked, moved_to: `${SITE}${target}` }, text: `旧编码 ${asked} 在 2025 修订版重建时并入了学科概览（学段目标），没有单独的标准：${SITE}${target}` }
                }
                movedFrom = asked
                // "/standards/MA-S2-NA-02#MA-S2-NA-02.1" → the 要点 it joined, or the standard
                const [path, anchor] = target.slice('/standards/'.length).split('#')
                code = anchor || path
            }
            const found = await ctx.v2.find(code)
            if (!found) throw new ToolInputError(await codeHint(asked, ctx))
            const { standard, subject } = found
            const focus = code !== standard.code ? code : null
            // an old standard code that was split goes to the first of its parts, which share its 学段 and level1 (科学
            // 2026-12); one that was merged into another standard goes to its first 要点 there (地理 2026-12)
            const movedStandard = Boolean(movedFrom && V2_CODE.test(movedFrom) && !/\.\d+$/u.test(movedFrom))
            const splitInto = movedStandard && !focus ? subject.standards.filter(item => item.stage_code === standard.stage_code && item.level1 === standard.level1).map(item => item.code) : null
            const indicators = standard.indicators.map(item => ({ code: item.code, text: item.text, page: pagesNote(item.pages), grades: item.grades || null, revised_2025: item.check?.status === 'revised' }))
            const requirements = (standard.requirements || []).map(item => ({ text: item.text, page: pagesNote(item.pages) }))
            // 学业要求 for most subjects; 艺术 keeps its 内容要求 here.
            const requirementsLabel = [...new Set((standard.requirements || []).map(item => item.section).filter(Boolean))]
            const requirementsTitle = requirementsLabel.length === 1 ? requirementsLabel[0] : '学业要求'
            const data = { ...briefStandard(standard, subject), ...(movedFrom ? { moved_from: movedFrom } : {}), ...(splitInto ? { split_into: splitInto } : {}), ...(focus ? { focus_indicator: focus } : {}), indicators, requirements, url: standardUrl(standard.code, focus), source: SOURCE_NOTE }
            const lines = [
                `${standard.code} ${standard.level2}（${subject.subject} · ${data.stage} · ${standard.level1}）`,
                splitInto ? `（旧编码 ${movedFrom} 已按课标更细一级的内容拆成 ${splitInto.length} 条标准：${splitInto.join('、')}；下面是第一条）` : movedStandard && focus ? `（旧编码 ${movedFrom} 的标准已并入这条标准，从要点 ${focus} 起）` : movedFrom ? `（旧编码 ${movedFrom} 已并入这条标准${focus ? `的要点 ${focus}` : ''}）` : '',
                `标准句（${data.statement_source}）：${standard.statement}`,
                '要点（课标原文）：',
                ...indicators.map(item => `${item.code === focus ? '→ ' : '- '}${item.code} ${item.text}（${item.page}${item.grades ? `，${item.grades.join('、')} 年级` : ''}${item.revised_2025 ? '，2025 修订有改动' : ''}）`),
                ...(requirements.length ? [`${requirementsTitle}（课标原文）：`, ...requirements.map(item => `- ${item.text}（${item.page}）`)] : []),
                `链接：${data.url}`,
                SOURCE_NOTE
            ]
            return { data, text: lines.filter(Boolean).join('\n') }
        }
    },
    {
        name: 'list_standards',
        title: '列出一门学科的标准',
        description: '列出一门学科（可限定一个学段）的全部标准：编码、名称、领域、要点条数；学科写「音乐」「美术」时只列艺术课标里的那一门。用来看全貌。要找某个教学内容对应的课标，请直接用 search_standards；要找教材的某一课，用 find_textbook_chapter，不必逐条用 get_standard 打开。List a subject\'s standards.',
        inputSchema: {
            type: 'object',
            properties: { subject: { type: 'string', description: '学科，例如「历史」或 history' }, stage: { type: 'string', description: '学段或年级，可选，例如「五年级」「第二学段」、英语「二级」、体育「水平三」' } },
            required: ['subject'],
            additionalProperties: false
        },
        async run(args, ctx) {
            refuseSenior(args.subject, args.stage)
            const slug = (await subjectSlug(args.subject, ctx))!
            const subject = (await ctx.v2.subject(slug))!
            const only = stageOf(subject, args.stage)
            const branch = artsBranch(str(args.subject))
            const stages = subject.stages.filter(st => !only || st.stage_code === only.stage_code).map(st => ({
                stage: st.label,
                standards: subject.standards.filter(s => s.stage_code === st.stage_code && inBranch(s.code, branch)).map(s => ({ code: s.code, name: s.level2, level1: s.level1, indicator_count: s.indicators.length, url: standardUrl(s.code) }))
            }))
            return {
                data: { subject: subject.subject, stages },
                text: [`${subject.subject}课程标准（2022年版2025年修订）`, ...stages.flatMap(st => [`【${st.stage}】`, ...st.standards.map(s => `- ${s.code} ${s.name}（${s.level1}，${s.indicator_count} 条要点）`)]), `学科页：${SITE}/subjects/${slug}`].join('\n')
            }
        }
    },
    {
        name: 'get_stage_goals',
        title: '学段目标',
        description: '查看一门学科各学段的学段目标（体育为水平目标），课标原文，按核心素养或学科分组。语文、英语的学段要求/学段目标已是标准本身，请用 list_standards；初中新增五科只有一个学段。Stage goals of a subject.',
        inputSchema: {
            type: 'object',
            properties: { subject: { type: 'string', description: '学科' }, stage: { type: 'string', description: '学段或年级，可选' } },
            required: ['subject'],
            additionalProperties: false
        },
        async run(args, ctx) {
            refuseSenior(args.subject, args.stage)
            const slug = (await subjectSlug(args.subject, ctx))!
            const subject = (await ctx.v2.subject(slug))!
            const only = stageOf(subject, args.stage)
            // 艺术's goals are grouped by its branches (「唱游·音乐」「美术」): 「音乐」 asked for is that group
            const branch = slug === 'arts' ? ARTS_BRANCHES.find(([, code]) => code === artsBranch(str(args.subject)))?.[0] : null
            const goals = (subject.stage_overview?.stage_goals || []).filter(g => (!only || g.stage === only.stage) && (!branch || branch.test(g.group || '')))
            if (!goals.length) return { data: { subject: subject.subject, goals: [] }, text: `${subject.subject}在 kebiao 上没有单列的学段目标（语文、英语的学段目标就是各条标准；初中新增学科只有一个学段）。可以用 list_standards 查看。` }
            const notes = (subject.stage_overview?.stage_notes || []).map(n => n.text)
            const data = goals.map(g => ({ stage: subject.stages.find(st => st.stage === g.stage)?.label || g.stage, group: g.group, items: g.items.map(item => ({ text: item.text, page: pagesNote(item.pages) })) }))
            return {
                data: { subject: subject.subject, goals: data, notes },
                text: [`${subject.subject}${slug === 'pe' ? '水平目标' : '学段目标'}（课标原文）`, ...data.flatMap(g => [`【${g.stage}${g.group ? ` · ${g.group}` : ''}】`, ...g.items.map(item => `- ${item.text}（${item.page}）`)]), ...notes, `学科页：${SITE}/subjects/${slug}`].join('\n')
            }
        }
    },
    {
        name: 'get_textbook_links',
        title: '标准对应的教材',
        description: '从一条课标反查教材：查看一条标准或要点在哪些教材的哪一课教（人教版、统编版、北师大版、外研社版等）：kebiao 逐课判断，每条注明依据的原话和出处（教材某页、国家平台教学设计，或只有课题）；没有逐课结果的，再列机器对齐的单元。都待核验。Textbook lessons and chapters for a standard.',
        inputSchema: {
            type: 'object',
            properties: { code: { type: 'string', description: '标准或要点编码' } },
            required: ['code'],
            additionalProperties: false
        },
        async run(args, ctx) {
            const asked = normCode(args.code)
            const found = await ctx.v2.find(asked)
            if (!found) throw new ToolInputError(await codeHint(asked, ctx))
            const { standard } = found
            // lesson by lesson, with the textbook's own words (教材与课标对应)
            const wanted = (point: string) => (/\.\d+$/u.test(asked) ? point === asked : point.replace(/\.\d+$/u, '') === standard.code)
            const lessons: Array<{ edition_id: string, textbook: string, unit: string, lesson: string, point: string, relation: string, quote: string, where: string, cite: string, url: string }> = []
            for (const [edition, textbook, unit, title, , , matches] of (await ctx.v2.lessonAlignment()).lessons) {
                for (const [point, relation, quote, source, page] of matches) {
                    if (wanted(point)) lessons.push({ edition_id: edition, textbook, unit, lesson: title, point, relation: relation === 'T' ? '主要在教' : '也涉及', quote, where: SOURCE_LABEL(source, page), cite: quoteLine(quote, source, page), url: `${SITE}/textbooks/${edition}/standards` })
                }
            }
            // the library's books before the editions judged on lesson titles (pf_), whose quotes are not from the book
            const pilot = (item: { edition_id: string }) => Number(item.edition_id.startsWith('pf_'))
            lessons.sort((a, b) => (a.relation === b.relation ? 0 : a.relation === '主要在教' ? -1 : 1) || pilot(a) - pilot(b) || a.textbook.localeCompare(b.textbook, 'zh-Hans-CN', { numeric: true }))
            const items: Array<{ textbook: string, chapter: string | null, printed_page: unknown, url: string, status: string }> = []
            const seen = new Set<string>()
            const push = (item: { textbook: string, chapter: string | null, printed_page: unknown, url: string, status: string }) => {
                const key = `${item.textbook}|${item.chapter || ''}`
                if (!seen.has(key)) { seen.add(key); items.push(item) }
            }
            for (const link of (await ctx.v2.textbookLinks()).standards[standard.code] || []) {
                push({ textbook: link.textbook_title, chapter: link.title, printed_page: link.printed_page, url: link.unit_id ? `${SITE}/textbook-units/${link.unit_id}` : `${SITE}/textbooks/${link.edition_id}`, status: '机器对齐，待核验' })
            }
            for (const old of standard.legacy_codes || []) {
                for (const raw of await ctx.textbookRepository.getTextbooksForStandard(old)) {
                    const chapter = String(raw.unit_title || raw.node_title || '') || null
                    if (!chapter && !raw.pdf_page) continue
                    push({ textbook: String(raw.textbook_title || ''), chapter, printed_page: raw.printed_page ?? null, url: raw.unit_id ? `${SITE}/textbook-units/${raw.unit_id}` : `${SITE}/textbooks/${raw.edition_id}`, status: raw.review_status === 'approved' ? '已核验' : '机器对齐，待核验' })
                }
            }
            const shown = items.slice(0, lessons.length ? 6 : 12)
            const lessonLines = lessons.slice(0, 12).map(item => `- ${item.textbook} · ${item.unit}${item.lesson && item.lesson !== item.unit ? ` · ${item.lesson}` : ''}：${item.relation} ${item.point}，${item.cite} ${item.url}`)
            return {
                data: { code: asked, name: standard.level2, lessons: lessons.slice(0, 12), lesson_total: lessons.length, textbooks: shown, total: items.length },
                text: lessons.length || shown.length
                    ? [
                        ...(lessons.length ? [`${asked} ${standard.level2} 在这些课教（kebiao 逐课判断，每条注明依据的原话和出处，${lessons.length} 处，待核验）：`, ...lessonLines] : []),
                        ...(shown.length ? [`${lessons.length ? '另外，机器按单元对齐的' : `${standard.code} ${standard.level2} 对应的`}教材（${items.length} 处${items.length > shown.length ? `，列出前 ${shown.length} 处` : ''}）：`, ...shown.map(item => `- ${item.textbook}${item.chapter ? ` · ${item.chapter}` : '（整册）'}${item.printed_page ? `，第 ${item.printed_page} 页` : ''}（${item.status}）${item.url}`)] : [])
                    ].join('\n')
                    : `${standard.code} ${standard.level2} 暂时没有对应到具体教材。`
            }
        }
    },
    {
        name: 'find_textbook_chapter',
        title: '从教材的一课找课标',
        description: '老师说的是教材里的一课时用它。把老师的原话放进 query 即可，例如「人教版 八年级上册 光的反射」「统编版四年级上册《观潮》」「五下 分数的基本性质」，工具会认出版本、年级、册次和学科。返回这一课「主要在教」「也涉及」的课标要点：要点原文和课标页码、依据的原话和出处（教材某页、国家平台教学设计，或只有课题）、这一课的课堂学习目标；再列机器按目录对齐的章节。对应关系是 kebiao 逐课判断，引用时注明「待核验」。kebiao 没有收录老师说的版本（如沪教版、译林版）时会明说，并列出其他版本的同名课供核对；找不到时如实告诉老师，不要编造。Find a textbook lesson the way teachers name it, with the standards it teaches.',
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: '老师对这一课的说法，可以带版本和年级册次，例如「人教版 八年级上册 光的反射」；只写课题也可以' },
                subject: { type: 'string', description: '学科，可选，例如「物理」' },
                grade: { type: 'string', description: '年级，可选，例如「八年级」「8」' },
                edition: { type: 'string', description: '教材版本，可选，例如「人教版」「统编版」「北师大版」「外研版」' },
                volume: { type: 'string', description: '册次，可选：上册、下册、全一册' }
            },
            required: ['query'],
            additionalProperties: false
        },
        async run(args, ctx) {
            const raw = str(args.query).slice(0, 200)
            if (raw.replace(/\s+/gu, '').length < 2) throw new ToolInputError('请给出至少两个字的课题，例如「光的反射」。')
            refuseSenior(raw, args.subject, args.grade, args.edition)
            const manifest = await ctx.v2.manifest()
            const asked = parseLessonQuery(raw, [...(manifest?.subjects.map(s => s.subject) || []), ...Object.keys(SUBJECT_ALIASES)])
            if (str(args.edition)) asked.publisher = editionOf(str(args.edition))
            if (str(args.volume)) asked.volume = volumeOf(str(args.volume))
            asked.grade = gradeOf(args.grade) ?? asked.grade
            const subjectWord = str(args.subject) || asked.subject
            const slug = subjectWord ? await subjectSlug(subjectWord, ctx, false) : null
            // 美术 and 音乐 are separate books under one 艺术 standard
            const bookSubject = subjectWord === '美术' ? 'art' : subjectWord === '音乐' ? 'music' : null
            if (asked.title.length < 2) throw new ToolInputError(`「${raw}」里没有课题。请写上这一课的题目，例如「人教版 八年级上册 光的反射」。`)
            const understood = [asked.publisher, asked.grade ? `${asked.grade} 年级` : '', asked.volume, subjectWord, asked.label].filter(Boolean).join(' · ')

            // every textbook's units, chapters and lessons, read from its 目录 at build time, with the standards aligned to its pages
            const index = await ctx.v2.textbookChapters()
            const alignment = await ctx.v2.lessonAlignment()
            const v2Slug = (bookSlug: string) => (['art', 'music'].includes(bookSlug) ? 'arts' : bookSlug)
            const bookOf = (edition: string) => index.books[edition] || alignment.platform_books?.[edition]
            const filtered = !!(slug || bookSubject || asked.grade || asked.volume)
            const fits = (edition: string, withVolume: boolean, strict = true) => {
                const book = bookOf(edition)
                if (!book) return !strict || !filtered
                if (!strict) return true
                return (!slug || v2Slug(book[1]) === slug) && (!bookSubject || book[1] === bookSubject) && (!asked.grade || book[2] === asked.grade)
                    && (!withVolume || !asked.volume || book[3].split('·')[0] === asked.volume)
            }
            // best title first, then the edition asked for, then the library's own books. A volume asked for is dropped when nothing
            // has it, or when the edition asked for has the lesson only in its other volume: a teacher's own edition comes before
            // the volume they named. Rows of another volume are marked offVolume so the answer can say so.
            const rank = <T>(rows: T[], edition: (row: T) => string, score: (row: T) => number, strict = true) => {
                const pass = (withVolume: boolean) => rows.map(row => ({ row, edition: edition(row), score: score(row) }))
                    .filter(x => x.score > 0 && fits(x.edition, withVolume, strict))
                    .map(x => {
                        const book = bookOf(x.edition)
                        const publisher = publisherOf(book?.[0] || '')
                        const offVolume = strict && !!asked.volume && !!book && book[3].split('·')[0] !== asked.volume
                        return { ...x, title: x.score, publisher, offVolume, score: x.score + (asked.publisher && publisher === asked.publisher ? 30 : 0) + (x.edition.startsWith('ed_') ? 3 : 0) }
                    })
                    .sort((a, b) => b.score - a.score)
                const exact = pass(true)
                if (!asked.volume || !strict) return exact
                const ofEdition = (items: { publisher: string | null }[]) => !!asked.publisher && items.some(x => x.publisher === asked.publisher)
                if (exact.length && (!asked.publisher || ofEdition(exact))) return exact
                const loose = pass(false)
                return exact.length && !ofEdition(loose) ? exact : loose
            }
            // with the edition asked for found, other editions only get a mention; with none of it found, `missed` says so
            const focus = <T extends { publisher: string | null, edition: string }>(items: T[]) => {
                if (!asked.publisher) return { items, others: [] as string[], missed: false }
                if (!items.some(x => x.publisher === asked.publisher)) return { items, others: [] as string[], missed: items.length > 0 }
                const others = [...new Set(items.filter(x => x.publisher !== asked.publisher).map(x => bookOf(x.edition)?.[0]).filter(Boolean) as string[])]
                return { items: items.filter(x => x.publisher === asked.publisher), others, missed: false }
            }

            // first the lessons judged one by one on their own pages, with the textbook's own words; a unit title brings its first lessons
            // A quoted title with words around it has two readings, and the better one counts. A title that is all the words
            // comes before one that is only the quoted part: by 5, more than the 3 a book of the library's own adds below.
            const scoreOf = (title: string) => {
                const quoted = titleScore(title, asked.title)
                if (!asked.alt) return quoted
                const whole = titleScore(title, asked.alt)
                return Math.max(quoted, whole) + (whole === 100 ? 5 : 0)
            }
            const lessonScore = ([, , unit, title]: LessonAlignRow) => {
                const own = scoreOf(title)
                const byUnit = title !== unit ? scoreOf(unit) : 0
                return Math.max(own, byUnit >= 60 ? byUnit - 30 : 0)
            }
            const perUnit = new Map<string, number>()
            const rankedLessons = focus(rank(alignment.lessons, row => row[0], lessonScore).filter(({ row }) => {
                const key = `${row[0]}|${row[2]}`
                perUnit.set(key, (perUnit.get(key) || 0) + 1)
                return perUnit.get(key)! <= 3
            }))
            const rankedChapters = focus(rank(index.chapters, row => row[0], ([, title]) => scoreOf(title)))
            // A chapter of the book asked for that has exactly this title comes before lessons that only resemble it: a lesson
            // of another edition or volume, or one whose title is a part of the words asked (「化学性质」 for 「酸的化学性质」).
            const fitsAsked = (x: { publisher: string | null, offVolume: boolean }) => (!asked.publisher || x.publisher === asked.publisher) && !x.offVolume
            const exactChapter = rankedChapters.items.some(x => x.title >= 100 && fitsAsked(x))
            // One lesson can be in a book twice: under its printed title, and as 「单元_课题」 from the platform's lesson list.
            // The better match of the two is kept. The same title in another unit (every chapter has a 「小结」) is another lesson,
            // and so are two platform names that end alike (「Start up_1 Read and answer」, 「Speed up_1 Read and answer」).
            const listed = new Map<string, boolean>()
            const lessonItems = rankedLessons.items
                .filter(x => !exactChapter || (x.title >= 60 && fitsAsked(x)))
                .filter(x => {
                    const platform = x.row[3].includes('_')
                    const key = `${x.edition}|${x.row[2]}|${normTitle(x.row[3].split('_').pop()!)}`
                    const first = listed.get(key)
                    if (first === undefined) listed.set(key, platform)
                    return first === undefined || first === platform
                })
                .slice(0, asked.publisher ? 4 : 6)
            const lessonHits = lessonItems.map(x => x.row)
            // the lesson was found in the edition asked for: chapters of other editions would only blur it
            const chapterItems = lessonHits.length && !rankedLessons.missed && rankedChapters.missed ? [] : rankedChapters.items.slice(0, lessonHits.length ? 3 : 8)
            const hits = chapterItems.map(x => x.row)
            const otherEditions = [...new Set([...rankedLessons.others, ...rankedChapters.others])].slice(0, 5)
            // what was asked for and not found, said in words: the lessons below are then from another edition or volume
            const shown = lessonItems.length ? lessonItems : chapterItems
            const missedEdition = shown.length > 0 && (lessonItems.length ? rankedLessons.missed : rankedChapters.missed)
            const missedVolume = shown.some(x => x.offVolume)
            const unheld = notHeld(asked.publisher)
            const mismatch = missedEdition || missedVolume
                ? `${unheld}没有找到${[asked.publisher, asked.grade ? `${GRADE_CN[asked.grade - 1]}年级` : '', asked.volume].filter(Boolean).join('')}的这一课，下面是其他${[missedEdition ? '版本' : '', missedVolume ? '册次' : ''].filter(Boolean).join('或')}里的，请先核对。`
                : null

            const indicatorOf = async (point: string) => {
                const found = await ctx.v2.find(point)
                const item = found?.standard.indicators.find(entry => entry.code === point)
                return item ? { text: item.text, page: pagesNote(item.pages) } : { text: '', page: '' }
            }
            const results = []
            for (const [edition, title, printedPage, , unitId, codes] of hits) {
                const [textbook, bookSlug, bookGrade] = index.books[edition]
                const standards = []
                for (const code of codes) {
                    const found = await ctx.v2.find(code)
                    if (found) standards.push({ code, name: found.standard.level2, subject: found.subject.subject, stage: stageLabel(found.standard, found.subject), url: standardUrl(code) })
                }
                // a chapter with no aligned pages gets the standards its own title finds, marked as a search
                let via = 'aligned'
                if (!standards.length) {
                    const name = title.replace(TITLE_PREFIX, '')
                    const response = await ctx.repository.smartSearchStandards({ query: name, subjects: [v2Slug(bookSlug)], grade_bands: [BAND_OF_GRADE(bookGrade)], limit: 3 })
                    for (const r of response.results.filter(x => x.match_strength === 'direct')) {
                        const found = await ctx.v2.find(r.code)
                        if (found) standards.push({ code: r.code, name: found.standard.level2, subject: found.subject.subject, stage: stageLabel(found.standard, found.subject), url: standardUrl(r.code) })
                    }
                    via = standards.length ? 'title_search' : 'none'
                }
                results.push({ textbook, chapter: title, printed_page: printedPage, url: unitId ? `${SITE}/textbook-units/${unitId}` : `${SITE}/textbooks/${edition}`, standards, via })
            }
            const note = { aligned: '按教材页码对齐', title_search: '这一章没有页码对齐，按章节标题检索，仅供参考', none: '暂无对应课标' } as Record<string, string>
            const lessons = await Promise.all(lessonHits.map(async ([edition, textbook, unit, title, lessonId, pdfPage, matches]) => {
                const goals = await ctx.v2.lessonGoals(edition, lessonId)
                return {
                    textbook: bookOf(edition)?.[0] || textbook, unit, lesson: title, pdf_page: pdfPage, url: `${SITE}/textbooks/${edition}/standards#lesson-${lessonId}`,
                    points: await Promise.all(matches.map(async ([point, relation, quote, source, page]) => {
                        const indicator = await indicatorOf(point)
                        return { point, relation: relation === 'T' ? '主要在教' : '也涉及', text: indicator.text, page: indicator.page, quote, where: SOURCE_LABEL(source, page), cite: quoteLine(quote, source, page), url: standardUrl(point.replace(/\.\d+$/u, ''), point) }
                    })),
                    objectives: (goals?.items || []).map(([text, basis, from, show]) => ({ text, basis, from, show }))
                }
            }))
            const lessonText = lessons.map(item => `- ${item.textbook} · ${item.unit}${item.lesson !== item.unit ? ` · ${item.lesson}` : ''} ${item.url}\n${item.points.map(point => `  ${point.relation} ${point.point}${point.text ? `「${point.text}」（${point.page}）` : ''}\n    ${point.cite}`).join('\n') || '  没找到这一课主要在教的要点'}${item.objectives.length ? `\n  课堂学习目标（kebiao 依据要点原文起草，待核验）：\n${item.objectives.map((goal, k) => `   ${k + 1}. ${goal.text}（依据 ${goal.basis.join('、')}「${goal.from}」）`).join('\n')}` : ''}`)
            const chapterText = results.map(r => `- ${r.textbook} · ${r.chapter}${r.printed_page ? `（第 ${r.printed_page} 页）` : ''} ${r.url}\n  ${r.standards.length ? `${r.standards.map(s => `${s.code} ${s.name}（${s.subject} · ${s.stage}）`).join('；')}（${note[r.via]}）` : note.none}`)
            // nothing under the filters: say where a lesson of that title does exist, so the next call can fix the grade or edition
            const elsewhere = !lessons.length && !results.length && filtered
                ? [...new Set(rank(alignment.lessons, row => row[0], lessonScore, false).slice(0, 12).map(x => bookOf(x.edition)?.[0]).filter(Boolean) as string[])].slice(0, 4)
                : []
            const data = { query: raw, understood: { edition: asked.publisher, grade: asked.grade, volume: asked.volume, subject: subjectWord || null, title: asked.title }, mismatch, lessons, results, other_editions: otherEditions, elsewhere }
            return {
                data,
                text: lessons.length || results.length
                    ? [
                        `按「${understood}」查找。`,
                        ...(mismatch ? [mismatch] : []),
                        ...(lessons.length ? [`找到 ${lessons.length} 节课（kebiao 逐课判断，每条注明依据的原话和出处，待核验）：`, ...lessonText] : []),
                        ...(otherEditions.length ? [`其他版本也有这一课：${otherEditions.join('、')}。`] : []),
                        ...(results.length ? [`${lessons.length ? '另外，' : ''}找到 ${results.length} 个教材章节（对应关系为机器对齐，待核验）：`, ...chapterText] : []),
                        SOURCE_NOTE
                    ].join('\n')
                    : `${unheld}按「${understood}」没有找到这一课。${elsewhere.length ? `同名的课在：${elsewhere.join('、')}，请核对年级、册次或版本。` : '可以只写课题再试，或用 search_standards 按内容检索。'}`
            }
        }
    },
    {
        name: 'check_objectives',
        title: '目标体检',
        description: '老师已经写好的学习目标，逐条对照课标要点体检：依据哪条要点、出自要点原文的哪几个字、程度比要点高还是低、缺不缺条件/行为/程度，并给一条「学生能……」的改写；另查看不见的动词、主语不是学生、课标「不包括」的内容。给出学科、年级和课题（或要点编码）。只有这个工具会调用 AI：一次约 5–25 秒，目标文字会发给 kebiao 使用的大模型服务，请不要带学生姓名等个人信息；没有完成时会如实说明，可以稍后重试。Check a teacher\'s own learning objectives against the standards (the one tool that calls an AI model).',
        callsAi: true,
        inputSchema: {
            type: 'object',
            properties: {
                objectives: { type: 'string', description: '老师写的学习目标，一行一条' },
                subject: { type: 'string', description: '学科，例如「数学」或 math' },
                grade: { type: 'string', description: '年级，例如「五年级」「8」' },
                topic: { type: 'string', description: '课题或教学内容，例如「分数的基本性质」，可选' },
                codes: { type: 'array', items: { type: 'string' }, description: '这节课依据的要点或标准编码，可选；给了就以这些为主对照（不足三条时再按目标内容补找一两条）' }
            },
            required: ['objectives', 'subject'],
            additionalProperties: false
        },
        async run(args, ctx) {
            const started = performance.now()
            refuseSenior(args.subject, args.grade, args.topic)
            // as on the site's own 目标体检: names, phone numbers and the like are taken out before anything is searched or sent
            const text = redactSensitiveText(str(args.objectives).slice(0, 3000)).text
            const objectives = splitObjectives(text)
            if (!objectives.length) throw new ToolInputError('请给出至少一条学习目标，一行一条。')
            const slug = await subjectSlug(args.subject, ctx)
            const grade = gradeOf(args.grade)
            const topic = redactSensitiveText(str(args.topic)).text.slice(0, 60)
            // codes are checked against only when they are this subject's, and the grade's when one is given: 数学
            // objectives are not held up to 物理 要点, nor 五年级 ones to 初中 要点
            const given = (Array.isArray(args.codes) ? args.codes : []).map(code => str(code)).filter(Boolean)
            const codes: string[] = []
            for (const code of given) {
                const found = await ctx.v2.find(code)
                const grades = found?.subject.stages.find(st => st.stage_code === found.standard.stage_code)?.grades
                if (found?.subject.subject_slug === slug && (!grade || !grades || grades.includes(grade))) codes.push(code)
            }
            if (given.length && !codes.length) throw new ToolInputError(`${given.slice(0, 3).join('、')} 不是${(await ctx.v2.subject(slug!))!.subject}${grade ? `${GRADE_CN[grade - 1]}年级` : ''}的要点或标准编码。可以不填 codes，按课题找；或先用 search_standards 找到编码。`)
            const { points, taught } = await objectiveCheckPoints({ objectives, slug: slug!, grade, topic, codes }, ctx)
            if (!points.length) return { data: { objectives, points: [] }, text: '没有找到可对照的课标要点；请给出课题，或用 search_standards 找到要点编码后放进 codes。' }
            // The one tool that calls the AI. /mcp and the plugin API have a looser limit than the AI routes, so a call that
            // gets this far spends the caller's own AI budget, and all callers on this instance share a cap. A call turned
            // away above for what it lacks costs nothing.
            if (ctx.aiBudget && !ctx.aiBudget()) throw new ToolBusyError('这一分钟的目标体检次数用完了，请一分钟后再试；其他工具不受影响。', 429)
            const minute = Math.floor(Date.now() / 60000)
            if (aiCalls.minute !== minute) Object.assign(aiCalls, { minute, count: 0 })
            if (++aiCalls.count > AI_TOOL_CALLS_PER_MINUTE) throw new ToolBusyError('这一分钟体检的人有点多，请一分钟后再试；其他工具不受影响。', 429)
            const run = await checkWithinBudget(timeoutMs => checkObjectives(objectives, { line: `${grade ? `${grade}年级` : ''}${slug}${topic ? `，课题「${topic}」` : ''}`, subject_slug: slug!, points: points.slice(0, 24), taught, unitLessons: [] }, { timeoutMs }), { started })
            if (!run?.output) throw new ToolBusyError('目标体检这次没有完成（kebiao 的 AI 暂时没有答上来）。可以过一会儿再试一次；其他工具不受影响，也可以先用 find_textbook_chapter 或 get_standard 取这节课的要点原文，对照着看目标。')
            const LEVEL: Record<string, string> = { match: '程度相当', above: '超出要点', below: '没到要点', unclear: '程度没写清' }
            const lines = run.output.objectives.map((item, index) => [
                `${index + 1}. ${item.text}`,
                item.basis.length ? `   依据 ${item.basis.join('、')}${item.from ? `「${item.from}」` : ''}${item.level ? `（${LEVEL[item.level]}${item.level_note ? `：${item.level_note}` : ''}）` : ''} ${standardUrl(item.basis[0].replace(/\.\d+$/u, ''), item.basis[0])}` : '',
                item.missing.length ? `   缺：${item.missing.join('、')}` : '',
                ...item.flags.map(flag => `   · ${flag.message}`),
                item.rewrite ? `   可以这样写：${item.rewrite}` : ''
            ].filter(Boolean).join('\n'))
            // the limits are for the rule check; the answer keeps its old shape instead of repeating them for every 要点
            const shown = (point: CheckPoint) => ({ code: point.code, text: point.text, header: point.header })
            return {
                data: { ...run.output, uncovered: run.output.uncovered.map(shown), points: points.map(point => ({ ...shown(point), url: standardUrl(point.code.replace(/\.\d+$/u, ''), point.code) })) },
                text: [...(taught.length && !(Array.isArray(args.codes) && args.codes.length) ? [`「${topic}」这一课主要在教：${taught.join('、')}（kebiao 逐课判断，待核验）`] : []), `对照了 ${points.length} 条课标要点（kebiao 体检，引用的课标原词已核对，判断待老师核验）：`, ...lines, ...run.output.uncovered.map(point => `还没有目标落到 ${point.code}：${point.text}`), ...run.output.notes].join('\n')
            }
        }
    },
    {
        name: 'get_check_questions',
        title: '课堂诊断题',
        description: '取课堂诊断题（语文、数学、英语、道德与法治、历史、地理、科学、物理、化学、生物学、信息科技、体育与健康、音乐、美术、劳动）：全班用手势、拇指或举草稿纸一起作答的题，每个错误答案对应一种常见错法（为什么会错、课上怎么接），附正确做法和三级阶梯练习，可直接投影放映。按学科、课标要点或标准编码、年级、或关键词查。kebiao 编写，对应教材单元或课标学段。Whole-class diagnostic questions with misconception-tagged wrong answers, every subject.',
        inputSchema: {
            type: 'object',
            properties: {
                subject: { type: 'string', description: '学科，如「英语」或 english；不填时按编码判断，或在所有学科里找' },
                code: { type: 'string', description: '课标要点或标准编码，如 MA-S3-NA-01.3、PH-S4-MA-02.3' },
                grade: { type: 'integer', description: '年级 1–9' },
                topic: { type: 'string', description: '关键词，如「通分」「密度」「一般过去时」' },
                limit: { type: 'integer', description: '最多返回几题，默认 3，最多 8' }
            },
            additionalProperties: false
        },
        async run(args, ctx) {
            if (!ctx.checks) throw new ToolInputError('诊断题暂时不可用。')
            refuseSenior(args.subject, args.grade, args.topic)
            const subject = str(args.subject)
            const code = str(args.code)
            const topic = str(args.topic)
            const grade = Number(args.grade) || gradeOf(args.grade) || 0
            if (!code && !topic && !grade) throw new ToolInputError('请给出课标要点编码、年级或关键词，例如 subject「数学」、topic「通分」。')
            const banks = await ctx.checks.banksFor({ subject, code })
            if (subject && !banks.length) throw new ToolInputError(`「${subject}」还没有课堂诊断题。`)
            const limit = Math.min(8, Math.max(1, Number(args.limit) || 3))
            const found = banks.flatMap(bank => findChecks(bank, { code, grade, q: topic }).map(item => ({ item, bank })))
            const shown = found.slice(0, limit).map(({ item, bank }) => publicCheck(item, bank))
            const lines = shown.flatMap((item, index) => [
                `${index + 1}. 【${item.topic}】${item.textbook_unit}（${item.points.join('、')}）`,
                `   ${item.stem}${item.work ? ` ${item.work.join(' ')}` : ''}`,
                ...(item.options || []).map((option, n) => `   ${n + 1}. ${option}`),
                `   答案：${item.answer}；作答方式：${item.how_to_answer}`,
                ...item.wrong_answers.map(wrong => `   选「${wrong.answer}」可能是：${wrong.misconceptions.map(m => `${m!.name}（${m!.why} 课上可以：${m!.move}）`).join('；')}`),
                ...(item.step_error ? [`   这一步错在：${item.step_error.name}（${item.step_error.why} 课上可以：${item.step_error.move}）`] : []),
                ...(item.right.length ? [`   正确做法：${item.right.join(' ')}`] : []),
                ...(item.ladder.length ? [`   阶梯练习：${item.ladder.map((step, n) => `${n + 1}) ${step.q}（答案：${step.a}）`).join(' ')}`] : []),
                `   放映：${item.present_url}`
            ])
            return {
                data: { total: found.length, questions: shown, present_all: shown.length ? presentUrl(shown.map(item => item.id)) : null },
                text: shown.length
                    ? [`找到 ${found.length} 道课堂诊断题${found.length > shown.length ? `，列出前 ${shown.length} 道` : ''}：`, ...lines, `一起放映：${presentUrl(shown.map(item => item.id))}`].join('\n')
                    : '没有找到对应的课堂诊断题。可以换个关键词，或去 https://www.kebiao.org/checks 按学科和年级浏览。'
            }
        }
    },
    {
        name: 'compare_versions',
        title: '2022 与 2025 修订对照',
        description: '查看一条标准在 2025 修订版中改了哪些地方：改动的要点、修订版原文和其中新写入的文字。List what the 2025 revision changed in a standard.',
        inputSchema: {
            type: 'object',
            properties: { code: { type: 'string', description: '标准或要点编码' } },
            required: ['code'],
            additionalProperties: false
        },
        async run(args, ctx) {
            const found = await ctx.v2.find(normCode(args.code))
            if (!found) throw new ToolInputError(await codeHint(normCode(args.code), ctx))
            const { standard } = found
            const changes = [
                ...(standard.statement_check?.status === 'revised' ? [{ where: '标准句', text_2025: standard.statement, summary: String(standard.statement_check.summary || '') }] : []),
                ...standard.indicators.filter(item => item.check?.status === 'revised').map(item => ({ where: item.code, text_2025: item.text, summary: String(item.check?.summary || '') }))
            ]
            return {
                data: { code: standard.code, name: standard.level2, changes, url: standardUrl(standard.code) },
                text: changes.length
                    ? [`${standard.code} ${standard.level2}：2025 修订有 ${changes.length} 处改动（按 2022 年版与修订版扫描件逐句对照；只列修订版新写入的文字）`, ...changes.map(ch => `- ${ch.where}：${ch.summary}
  修订版原文：${ch.text_2025}`), `链接：${standardUrl(standard.code)}`].join('\n')
                    : `${standard.code} ${standard.level2} 的要点在 2025 修订版中没有发现改动（按 2022 年版与修订版逐句对照）。`
            }
        }
    }
]

export const findTool = (name: string) => KEBIAO_TOOLS.find(tool => tool.name === name) || null

/** Every answer leads back to kebiao.org, so a teacher reading an agent's reply can check the source. */
export function withKebiaoLink(text: string) {
    return /kebiao\.org/u.test(text) ? text : `${text}\n来源：kebiao 课标 ${SITE}`
}

/** Runs a tool for MCP and the plugin API alike. */
export async function runTool(tool: KebiaoTool, args: Record<string, unknown>, ctx: ToolContext) {
    const out = await tool.run(args, ctx)
    return { ...out, text: withKebiaoLink(out.text) }
}
