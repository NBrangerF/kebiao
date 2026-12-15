import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { loadV2Standard, loadV2Subject, statusLabel, gradesLabel, standardCodeOf, subjectOfCode, resolveLegacyCode } from '../data/v2Data.js'
import { loadLearningResourceCatalog, SUBJECT_COLORS } from '../data/dataLoader'
import { PageLoading, ErrorState, CopyLinkButton } from '../components/StateComponents'
import FavoriteButton from '../components/FavoriteButton'
import ShareStandardButton from '../features/share/ShareStandardButton'
import StandardTextbookLinks from '../features/textbooks/StandardTextbookLinks'
import { loadPlatforms, platformsFor } from '../features/learning-resources/platforms'
import { loadBank, loadChecksIndex, presentHref, subjectOfPoint } from '../features/checks/checksData.js'
import QuestionCard from '../features/checks/QuestionCard.jsx'
import ResourceBadges, { OpenOriginalLink } from '../features/learning-resources/ResourceBadges'
import { v2StandardMeta } from '../seo/pageMeta.js'
import { usePageMeta } from '../seo/usePageMeta.js'
import styles from './StandardV2Page.module.css'
import { useMyBook } from '../features/mybook/myBook.js'
import { trackUmamiEvent } from '../observability/umamiTelemetry.js'
import { standardPdfHref } from '../data/standardPdfs.js'

const pagesLabel = pages => (pages?.length ? `课标第 ${pages.join('、')} 页` : '')

// The page as a link into the official PDF when that subject's page offset has been checked (src/data/standardPdfs.js)
function PdfLink({ code, pages, className, children }) {
    const href = standardPdfHref(subjectOfCode(code), pages?.[0])
    if (!href) return children
    return (
        <a className={`${styles.pdfLink} ${className || ''}`} href={href} target="_blank" rel="noopener" onClick={() => trackUmamiEvent('standard_pdf_open', { standard_code: standardCodeOf(code) })}>
            {children}
        </a>
    )
}

function SourceLine({ code, section, pages, check, graph, withPages = true }) {
    const status = statusLabel(check)
    const pdfStatus = check?.status === 'ocr_doubt' || check?.status === 'table'
    const page = withPages ? pagesLabel(pages) : ''
    return (
        <p className={styles.source}>
            <span>
                {['课标原文', section].filter(Boolean).join(' · ')}
                {page ? <>{' · '}<PdfLink code={code} pages={pages}>{page}</PdfLink></> : null}
            </span>
            {status ? <span className={`${styles.flag} ${styles[check.status] || ''}`}>{pdfStatus ? <PdfLink code={code} pages={pages}>{status}</PdfLink> : status}</span> : null}
            {graph ? <Link className={styles.graphLink} to={graph}>前后联系 →</Link> : null}
        </p>
    )
}

// 星表: every section hangs from a rule, its name and notes in the left rail, its content on the right.
function Sec({ id, label, labelledBy, children, className = '' }) {
    return (
        <section className={`${styles.sec} ${className}`} id={id} aria-labelledby={labelledBy}>
            <div className={styles.lab}>{label}</div>
            <div className={styles.con}>{children}</div>
        </section>
    )
}

const pad2 = n => String(n).padStart(2, '0')
const pageSpan = pages => (pages?.length ? (pages.length > 1 ? `${pages[0]}–${pages.at(-1)}` : String(pages[0])) : '')

// The 要点 text with the words the 2025 revision newly wrote marked.
function withAdditions(text, added = []) {
    if (!added.length) return text
    const parts = []
    let rest = text
    for (const phrase of added) {
        const at = rest.indexOf(phrase)
        if (at < 0) continue
        parts.push(rest.slice(0, at), <mark key={phrase} className={styles.added}>{phrase}</mark>)
        rest = rest.slice(at + phrase.length)
    }
    return [...parts, rest]
}

// 复制这条要点: the sentence verbatim with its code, page and link, ready to paste into a 教案 or a chat
function CopyIndicatorButton({ item, subjectName, textRef }) {
    const [copied, setCopied] = useState(false)
    const timer = useRef(0)
    useEffect(() => () => window.clearTimeout(timer.current), [])
    async function copy() {
        const text = `${item.text}\n——${[item.code, `《义务教育${subjectName || ''}课程标准（2022年版2025年修订）》${item.pages?.length ? `第 ${item.pages.join('、')} 页` : ''}`, `https://www.kebiao.org/standards/${standardCodeOf(item.code)}`].filter(Boolean).join(' · ')}`
        try {
            await navigator.clipboard.writeText(text)
            setCopied(true)
            window.clearTimeout(timer.current)
            timer.current = window.setTimeout(() => setCopied(false), 1500)
            trackUmamiEvent('indicator_copy', { code: item.code })
        } catch {
            const node = textRef.current
            if (node && window.getSelection) {
                const range = document.createRange()
                range.selectNodeContents(node)
                const selection = window.getSelection()
                selection.removeAllRanges()
                selection.addRange(range)
            }
        }
    }
    return <button type="button" className={styles.indicatorCopy} onClick={copy} aria-label={`复制要点 ${item.code}`}><span aria-live="polite">{copied ? '已复制' : '复制'}</span></button>
}

// One 要点: the official sentence, its place in the 课标 and, folded away, the kebiao 表现示例.
function Indicator({ item, subjectName, dimmed, targeted, checks = 0, presentTo = '', gradeHeaded = false, labelHeaded = false }) {
    const revised = item.check?.status === 'revised'
    const gradeTag = item.grades?.length && !gradeHeaded
    const labelTag = item.label && !labelHeaded
    const textRef = useRef(null)
    return (
        <li id={item.code} className={`${styles.indicator} ${dimmed ? styles.dimmed : ''} ${targeted ? styles.targeted : ''}`}>
            <a className={styles.indicatorCode} href={`#${item.code}`} aria-label={`要点 ${item.code} 的链接`}>.{item.code.split('.').pop()}</a>
            <div className={styles.indicatorBody}>
            {labelTag || gradeTag || item.optional || revised ? (
                <div className={styles.indicatorTags}>
                    {labelTag ? <span className={styles.tag}>{item.label}</span> : null}
                    {gradeTag ? <span className={styles.gradeTag} title={item.grade_basis || ''}>{gradesLabel(item.grades)}</span> : null}
                    {item.optional ? <span className={styles.tag}>选学</span> : null}
                    {revised ? <span className={styles.revTag} title={item.check.summary}>2025 修订</span> : null}
                </div>
            ) : null}
            <p className={styles.indicatorText}><span ref={textRef}>{revised ? withAdditions(item.text, item.check.added) : item.text}</span> <CopyIndicatorButton item={item} subjectName={subjectName} textRef={textRef} /></p>
            {item.official_examples ? <p className={styles.officialExample}>{item.official_examples}</p> : null}
            <SourceLine code={item.code} section={item.section} pages={item.pages} check={item.check} withPages={false} graph={`/knowledge-graph/${subjectOfCode(item.code)}?focus=${item.code}`} />
            {checks && presentTo ? <p className={styles.checkLink}>这条要点有 {checks} 道诊断题 · <Link rel="nofollow" to={presentTo} onClick={() => trackUmamiEvent('checks_open', { where: 'standard' })}>放映</Link></p> : null}
            {item.examples.length ? (
                <details className={styles.examples}>
                    <summary>表现示例 · {item.examples.length} 条 <span>kebiao 整理</span></summary>
                    <ul>{item.examples.map(example => <li key={example.from}>{example.text}<small>原 {example.from}</small></li>)}</ul>
                </details>
            ) : null}
            {item.legacy_codes.length ? (
                <p className={styles.legacy}>
                    原编码 {item.legacy_codes.map((old, k) => <span key={old}>{k ? ' · ' : ''}<Link to={`/standards/${old}/v1`} title="查看 2022 年版拆解时的旧条目">{old}</Link></span>)}
                </p>
            ) : null}
            </div>
            <span className={styles.indicatorPage} aria-label={item.pages?.length ? pagesLabel(item.pages) : undefined}>{item.pages?.length ? <PdfLink code={item.code} pages={item.pages}>{`p.${pageSpan(item.pages)}`}</PdfLink> : ''}</span>
        </li>
    )
}

// A list of official passages is titled by the 课标 section its items come from, when they share one.
const sectionOf = (items, fallback) => {
    const sections = [...new Set((items || []).map(item => item.section).filter(Boolean))]
    return sections.length === 1 ? sections[0] : fallback
}

function OfficialList({ title, items, id, code }) {
    if (!items?.length) return null
    return (
        <Sec id={id} label={<h2>{title}</h2>}>
            <ul className={styles.officialList}>
                {items.map((item, k) => (
                    <li key={k}>
                        <p>{item.text}</p>
                        <SourceLine code={code} section={item.section} pages={item.pages} check={item.check} />
                    </li>
                ))}
            </ul>
        </Sec>
    )
}

const NATIONAL_URL = id => `https://basic.smartedu.cn/syncClassroom/classActivity?activityId=${id}`

// The standard's 要点, verbatim with pages, as a prompt for the AI a teacher already uses (豆包、DeepSeek、元宝)
// 复制引用: code, name, every 要点 verbatim with its pages, and the source — the way the 数据 page says to cite
function CopyCitationButton({ standard, subjectName, stageLabel }) {
    const [copied, setCopied] = useState(false)
    const text = [
        `${standard.code} ${standard.level2}（${[subjectName, stageLabel, standard.level1].filter(Boolean).join(' · ')}）`,
        ...(standard.indicators || []).map(item => `${item.code} ${item.text}${item.pages?.length ? `（第 ${item.pages.join('、')} 页）` : ''}`),
        `——教育部《义务教育课程标准（2022年版2025年修订）》；kebiao 课标 https://www.kebiao.org/standards/${standard.code}`
    ].join('\n')
    async function copy() {
        try {
            await navigator.clipboard.writeText(text)
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1800)
        } catch { setCopied(false) }
    }
    return <button type="button" className="btn btn-secondary" onClick={copy} title="复制编码、要点原文、页码和出处">{copied ? '已复制' : '复制引用'}</button>
}

function CopyPromptButton({ standard, subjectName }) {
    const [copied, setCopied] = useState(false)
    // 数学 1–6 年级 states some limits (「不包括……」) in the 学业要求 rather than the 要点
    const limits = (standard.requirements || []).filter(item => /不包括|不要求/u.test(item.text))
    const text = [
        `请你作为${subjectName}教研员，依据下面这条课程标准，为（年级、教材、课题）写一份 40 分钟的教案。先告诉我这节课只落实其中哪几条要点。`,
        '',
        `${standard.code} ${standard.level2}（《义务教育课程标准（2022年版2025年修订）》）`,
        standard.statement,
        ...(standard.indicators || []).map(item => `- ${item.code}：${item.text}${item.pages?.length ? `（修订版第 ${item.pages.join('、')} 页）` : ''}`),
        ...limits.map(item => `- ${item.section || '学业要求'}：${item.text}${item.pages?.length ? `（修订版第 ${item.pages.join('、')} 页）` : ''}`),
        '',
        `要求：教学目标以「学生能」开头并注明依据的要点编码；先写评价任务再写教学过程；${limits.length ? '要点和学业要求' : '要点'}里写明「不包括」「不要求」的内容不要出现；不要编造课标编码或原文。`,
        `来源：kebiao.org/standards/${standard.code}`
    ].join('\n')
    async function copy() {
        try {
            await navigator.clipboard.writeText(text)
            setCopied(true)
        } catch { setCopied(false) }
    }
    return <button type="button" className={styles.badge} onClick={copy} title="复制这条标准的要点原文和写法要求，贴给豆包、DeepSeek 等">{copied ? '已复制提示词' : '复制成提示词'}</button>
}

// 教材里在哪教, in one line: each book that teaches this standard and how many of its lessons, linking to that book's
// 对应表 (the lessons, the textbook's words and their 课堂学习目标 are there). The 国家平台 同步课 fold under it. A
// standard no lesson was judged for keeps the page-matched books.
function useNationalLessons(code) {
    const [data, setData] = useState(undefined)
    useEffect(() => {
        let cancelled = false
        setData(undefined)
        fetch(`/data/v2/national-lessons/${code.slice(0, 2)}.json`)
            .then(response => (response.ok ? response.json() : null))
            .then(value => { if (!cancelled) setData(value) })
            .catch(() => { if (!cancelled) setData(null) })
        return () => { cancelled = true }
    }, [code])
    return data
}

// each book that teaches one of these 要点, with its lessons: the teacher's own book and edition first, then library
// books before the pf_ editions, in grade order
function booksFor(data, indicators, myBook) {
    const books = new Map()
    for (const item of indicators) {
        for (const [edition, textbook, , lessonId, , relation] of data?.points?.[item.code] || []) {
            const book = books.get(edition) || { edition, textbook, first: lessonId, lessons: new Set(), taught: new Set() }
            book.lessons.add(lessonId)
            if (relation === 'T') book.taught.add(lessonId)
            books.set(edition, book)
        }
    }
    // 「数学5年级上册（北师大版）」: two editions of a volume carry their edition in the label
    const own = book => (myBook?.edition === book.edition ? 2 : myBook?.edition_name && book.textbook.endsWith(`（${myBook.edition_name}）`) ? 1 : 0)
    return [...books.values()].sort((a, b) => own(b) - own(a) || Number(a.edition.startsWith('pf_')) - Number(b.edition.startsWith('pf_')) || a.textbook.localeCompare(b.textbook, 'zh-Hans-CN', { numeric: true }))
}

// 课堂诊断题 for this standard, one group per 要点. A bank is up to ~2 MB, so it loads when the section comes near.
const CHECKS_SHOWN = 2
function StandardChecks({ standard, counts }) {
    const [open, setOpen] = useState(() => /^#(standard-checks|checks-)/.test(window.location.hash))
    const [banks, setBanks] = useState(null)
    const groups = standard.indicators.filter(item => counts[item.code]?.length)
    const total = groups.reduce((n, item) => n + counts[item.code].length, 0)
    const slugs = useMemo(() => [...new Set(groups.map(item => subjectOfPoint(item.code)).filter(Boolean))], [groups])
    const slugKey = slugs.join(',')

    useEffect(() => {
        if (!open || !slugKey) return undefined
        let cancelled = false
        Promise.all(slugKey.split(',').map(slug => loadBank(slug).then(bank => [slug, bank])))
            .then(entries => { if (!cancelled) setBanks(Object.fromEntries(entries)) })
            .catch(() => { if (!cancelled) setBanks({}) })
        return () => { cancelled = true }
    }, [open, slugKey])

    if (!total) return null
    const back = `/standards/${standard.code}`
    const allIds = groups.flatMap(item => counts[item.code])
    return (
        <Sec id="standard-checks" labelledBy="checks-title" label={<><h2 id="checks-title">课堂诊断题</h2><p className={styles.labNote}>{total} 道 · 每道题对着这条标准的要点出，错选项对应一种常见错法</p></>}>
            {!open ? <button type="button" className={styles.checksToggle} onClick={() => { setOpen(true); trackUmamiEvent('checks_open', { where: 'standard' }) }}>看诊断题（{total}）</button> : (
            <div className={styles.checks}>
                <p className={styles.checksTop}><Link rel="nofollow" to={presentHref([...new Set(allIds)].slice(0, 30), { title: standard.level2, back })} onClick={() => trackUmamiEvent('checks_open', { where: 'standard' })}>放映这些题 →</Link></p>
                {groups.map(item => {
                    const ids = counts[item.code]
                    const bank = banks?.[subjectOfPoint(item.code)]
                    const shown = bank ? ids.map(id => bank.items.find(question => question.id === id)).filter(Boolean).slice(0, CHECKS_SHOWN) : []
                    return (
                        <div key={item.code} id={`checks-${item.code}`} className={styles.checkGroup}>
                            <h3><a href={`#${item.code}`}>要点 .{item.code.split('.').pop()}</a><span>{item.text}</span></h3>
                            {!banks ? <p className={styles.labNote}>正在载入题目…</p> : shown.length ? (
                                <div className={styles.checkCards}>{shown.map(question => <QuestionCard key={question.id} item={question} misconceptions={bank.misconceptions} back={back} headingLevel={4} />)}</div>
                            ) : <p className={styles.labNote}>题目暂时没能载入，<Link to={`/checks?point=${item.code}`}>去课堂诊断里看</Link>。</p>}
                            {ids.length > CHECKS_SHOWN ? <p className={styles.checkMore}><Link to={`/checks?point=${item.code}`}>这条要点的全部 {ids.length} 道题 →</Link></p> : null}
                        </div>
                    )
                })}
            </div>
            )}
        </Sec>
    )
}

function TextbookLine({ code, data, list }) {
    if (data === undefined) return null
    if (!list.length) return <Sec id="standard-textbooks" label={<h2>教材里在哪教</h2>}><StandardTextbookLinks standardCode={code} /></Sec>
    const lessons = data?.standards?.[code] || []
    return (
        <Sec
            id="standard-textbook-units"
            labelledBy="textbooks-title"
            label={<><h2 id="textbooks-title">教材里在哪教</h2><p className={styles.labNote}><span className={styles.inferTag}>待核验</span>kebiao 逐课读教材后判断</p></>}
        >
            <table className={styles.books}>
                <thead><tr><th scope="col">教材</th><th scope="col">这一条在书里</th></tr></thead>
                <tbody>
                    {list.map(book => (
                        <tr key={book.edition}>
                            <td><Link to={`/textbooks/${book.edition}/standards#lesson-${book.first}`}>{book.textbook}</Link></td>
                            <td className={styles.bookCount}><span>{book.taught.size ? `主要在教 ${book.taught.size} 课` : `涉及 ${book.lessons.size} 课`}</span></td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {lessons.length ? (
                <details className={styles.moreLessons}>
                    <summary>国家平台同步课 {lessons.length} 节</summary>
                    <ul className={styles.resourceList}>
                        {lessons.map(([, id, title, textbook, materials]) => (
                            <li key={id}>
                                <a href={NATIONAL_URL(id)} target="_blank" rel="noopener noreferrer">{title} ↗</a>
                                <span>{textbook}{materials.length ? ` · ${materials.map(index => data.materials[index]).join(' · ')}` : ''}</span>
                            </li>
                        ))}
                    </ul>
                    <p className={styles.blockNote}>国家中小学智慧教育平台免费提供，观看需登录平台账号。</p>
                </details>
            ) : null}
            <p className={styles.blockNote}>点书名看这本书的课标对应表：每一课教哪条、教材原话和这一课的学习目标。哪一条对不上，<Link rel="nofollow" to={`/feedback?code=${code}&title=${encodeURIComponent('「教材里在哪教」有误')}&message=${encodeURIComponent(`标准 ${code}：\n哪一课、哪一条不对，应该是：`)}`}>告诉我们</Link>。</p>
        </Sec>
    )
}

function Platforms({ subjectSlug, standard }) {
    const [platforms, setPlatforms] = useState([])
    useEffect(() => {
        let cancelled = false
        loadPlatforms().then(data => { if (!cancelled) setPlatforms(platformsFor(data.platforms, subjectSlug, standard).slice(0, 4)) })
        return () => { cancelled = true }
    }, [subjectSlug, standard])
    if (!platforms.length) return null
    return (
        <Sec id="standard-platforms" label={<><h2>国内官方平台</h2><p className={styles.labNote}>按学科和内容分类对应，课堂用法为 kebiao 整理</p></>}>
            <ul className={styles.resourceList}>
                {platforms.map(platform => (
                    <li key={platform.id}>
                        <a href={platform.url} target="_blank" rel="noopener noreferrer">{platform.title} ↗</a>
                        <span>{platform.provider} · {platform.cost}</span>
                        <p>{platform.how_to_use}</p>
                    </li>
                ))}
            </ul>
        </Sec>
    )
}

function LearningResources({ ids, legacyCodes }) {
    const [resources, setResources] = useState(null)
    useEffect(() => {
        let cancelled = false
        if (!ids.length) return undefined
        loadLearningResourceCatalog()
            .then(catalog => { if (!cancelled) setResources((catalog.resources || []).filter(r => ids.includes(r.id))) })
            .catch(() => { if (!cancelled) setResources([]) })
        return () => { cancelled = true }
    }, [ids])
    if (!ids.length || !resources?.length) return null
    return (
        <Sec id="standard-resources" label={<h2>学习资源</h2>}>
            <ul className={styles.resourceList}>
                {resources.map(resource => {
                    // why it fits: the note written for the old record it was filed under
                    const rationale = (resource.standards || []).find(item => legacyCodes.includes(item.code))?.rationale_zh
                    return (
                        <li key={resource.id}>
                            <Link to={`/learning-resources/${resource.id}`}>{resource.title_zh}</Link>
                            <span>{resource.provider}</span>
                            {rationale ? <p>{rationale}</p> : null}
                            <div className={styles.resourceFoot}>
                                <ResourceBadges resource={resource} />
                                <OpenOriginalLink resource={resource} />
                            </div>
                        </li>
                    )
                })}
            </ul>
        </Sec>
    )
}

export default function StandardV2Page() {
    const { code } = useParams()
    const { hash } = useLocation()
    const [searchParams] = useSearchParams()
    const standardCode = standardCodeOf(code)
    const [state, setState] = useState({ status: 'loading' })
    const [grade, setGrade] = useState(0)
    const from = searchParams.get('from')
    const target = decodeURIComponent(hash.replace(/^#/u, '')) || (code !== standardCode ? code : '')

    useEffect(() => {
        let cancelled = false
        setState({ status: 'loading' })
        setGrade(0)
        loadV2Standard(standardCode)
            .then(result => {
                if (cancelled) return
                setState(result?.subject ? { status: 'ready', ...result } : result ? { status: 'loading' } : { status: 'retired' })
                // Prerendered pages carry only this standard; fetch the subject for the neighbours.
                if (result && !result.subject?.standards) {
                    loadV2Subject(subjectOfCode(result.standard.code))
                        .then(subject => { if (!cancelled) setState({ status: 'ready', standard: result.standard, subject }) })
                        .catch(error => {
                            if (cancelled) return
                            // keep the prerendered subject and go without the neighbours
                            if (result.subject) setState({ status: 'ready', standard: result.standard, subject: { ...result.subject, standards: [] } })
                            else setState({ status: 'error', message: error.message })
                        })
                }
            })
            .catch(error => { if (!cancelled) setState({ status: 'error', message: error.message }) })
        return () => { cancelled = true }
    }, [standardCode])

    const { standard, subject } = state
    usePageMeta(standard && subject ? v2StandardMeta(standard, subject) : null)

    // 课堂诊断题 per 要点: one small index for every subject (舞蹈、戏剧 have no bank yet)
    const [checkCounts, setCheckCounts] = useState(null)
    useEffect(() => {
        let cancelled = false
        setCheckCounts(null)
        if (!subjectOfPoint(standardCode)) {
            setCheckCounts({})
            return undefined
        }
        loadChecksIndex().then(index => { if (!cancelled) setCheckCounts(index?.by_point || {}) })
        return () => { cancelled = true }
    }, [standardCode])

    const lessonData = useNationalLessons(standardCode)
    // the neighbours, question counts and textbooks each add lines near the top: show the page once all are in,
    // so it does not jump (the prerendered copy stays on screen until then)
    const pending = state.status === 'ready' && (!subject.standards || checkCounts === null || lessonData === undefined)

    // A 要点 that changed code when its standard was split (信息科技 2026-12): go to where it is now.
    const navigate = useNavigate()
    useEffect(() => {
        if (state.status !== 'ready' || !target || !/\.\d+$/u.test(target) || standard.indicators.some(item => item.code === target)) return undefined
        let cancelled = false
        resolveLegacyCode(target).then(to => {
            if (!cancelled && to?.startsWith('/standards/')) navigate(`${to.replace(/#.*/u, '')}?from=${encodeURIComponent(target)}${to.match(/#.*/u)?.[0] || ''}`, { replace: true })
        }).catch(() => {})
        return () => { cancelled = true }
    }, [state.status, standard, target, navigate])

    // A standard code retired when the standard was split (科学 2026-12): go to the first of its parts; or merged into
    // another (地理, 化学 2026-12): go to its first 要点 there, keeping the anchor so the page says 「已并入」.
    useEffect(() => {
        if (state.status !== 'retired') return undefined
        let cancelled = false
        resolveLegacyCode(standardCode)
            .then(to => {
                if (cancelled) return
                if (to?.startsWith('/standards/')) navigate(`${to.replace(/#.*/u, '')}?from=${encodeURIComponent(standardCode)}${to.match(/#.*/u)?.[0] || ''}`, { replace: true })
                else setState({ status: 'missing' })
            })
            .catch(() => { if (!cancelled) setState({ status: 'missing' }) })
        return () => { cancelled = true }
    }, [state.status, standardCode, navigate])

    // Open at the 要点 named in the hash (old links land here too).
    useEffect(() => {
        if (state.status !== 'ready' || pending || !target) return undefined
        const frame = requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ block: 'center' }))
        return () => cancelAnimationFrame(frame)
    }, [state.status, pending, target])

    const myBook = useMyBook()
    const books = useMemo(() => (lessonData ? booksFor(lessonData, standard?.indicators || [], myBook) : []), [lessonData, standard, myBook])

    const stage = useMemo(() => subject?.stages?.find(s => s.stage_code === standard?.stage_code), [subject, standard])
    const neighbours = useMemo(() => {
        const list = (subject?.standards || []).filter(s => s.stage_code === standard?.stage_code)
        const k = list.findIndex(s => s.code === standard?.code)
        return k < 0 ? {} : { prev: list[k - 1], next: list[k + 1], index: k + 1, total: list.length }
    }, [subject, standard])

    if (state.status === 'loading' || state.status === 'retired' || pending) return <PageLoading className="page-content container" message={`加载标准 ${standardCode}…`} />
    if (state.status !== 'ready') {
        return (
            <div className="page-content container">
                <ErrorState title="标准未找到" message={state.message || `找不到编码为 ${code} 的标准`} />
                <p className={styles.notFound}><Link to="/standards" className="btn btn-primary">按学科查找课标</Link><Link to="/" className="btn btn-secondary">返回首页</Link></p>
            </div>
        )
    }

    const slug = subject.subject_slug
    const gradeOptions = [...new Set(standard.indicators.flatMap(i => i.grades || []))].sort((a, b) => a - b)
    // 课标 lists this 学段's 要点 grade by grade (艺术 6–7): show them under its own 「6 年级」「7 年级」 subheads
    const gradeLists = gradeOptions.length > 1 && standard.indicators.every(i => i.grades?.length === 1 && i.grade_basis === '课标原文按年级列出') ? gradeOptions : null
    // 要点 under the 课标's own sub-headings (地理「（1）陆地和海洋」, 化学「3.2.1 元素」): each heading once, above its 要点.
    // Labels that name every 要点 on its own (体育 的六个方面, 跨学科主题) stay tags.
    const labelRuns = standard.indicators.every(i => i.label) ? standard.indicators.reduce((runs, i) => { if (runs.at(-1)?.label === i.label) runs.at(-1).items.push(i); else runs.push({ label: i.label, items: [i] }); return runs }, []) : []
    const labelLists = labelRuns.length > 1 && labelRuns.length < standard.indicators.length && new Set(labelRuns.map(r => r.label)).size === labelRuns.length ? labelRuns : null
    const indicatorGroups = gradeLists ? gradeLists.map(g => ({ key: g, head: `${g} 年级`, items: standard.indicators.filter(i => i.grades[0] === g) }))
        : labelLists ? labelLists.map(r => ({ key: r.label, head: r.label, items: r.items }))
        : [{ key: '', head: null, items: standard.indicators }]
    const gradesFromBooks = standard.indicators.some(i => i.grades?.length && i.grade_basis && !i.grade_basis.startsWith('课标原文'))
    const hasRevised = standard.indicators.some(i => i.check?.status === 'revised')
    const fromIndicator = from && (standard.indicators.find(i => i.legacy_codes.includes(from)) || standard.indicators.find(i => i.code === target))
    // a whole 2025 standard code in ?from= that lands on a whole standard was split (科学 2026-12) and this is its first
    // part; one that lands on a 要点 was merged into this standard from that 要点 on (地理 2026-12)
    const fromStandard = from && /^[A-Z]{2}-S\d-[A-Z]{2,3}-\d{2}$/u.test(from)
    const fromSplit = fromStandard && !/\.\d+$/u.test(target)
    const official = standard.statement_source === 'official'
    const shareURL = `${window.location.origin}/standards/${standard.code}`
    const checkTotal = standard.indicators.reduce((n, item) => n + (checkCounts[item.code]?.length || 0), 0)
    const allPages = [...new Set(standard.indicators.flatMap(item => item.pages || []))].sort((a, b) => a - b)
    const stageName = stage?.label || `${standard.stage} 年级`

    return (
        <article className={styles.page} data-kb-route="standard" data-kb-standard-version="v2" style={{ '--subject-color': SUBJECT_COLORS[slug] }}>
            <div className="container">
                {from ? (
                    <p className={styles.moved} role="note">
                        {fromSplit
                            ? <>旧编码 <code>{from}</code> 的标准已按课标更细一级的内容拆成几条，这是其中第一条，其余几条紧接在后面（页末「下一条」）。</>
                            : fromStandard && fromIndicator
                                ? <>旧编码 <code>{from}</code> 的标准已并入这条标准，从要点 <a href={`#${fromIndicator.code}`}>{fromIndicator.code}</a> 起。</>
                                : <>旧编码 <code>{from}</code> 已并入这条标准{fromIndicator ? <>的要点 <a href={`#${fromIndicator.code}`}>{fromIndicator.code}</a></> : null}。</>}
                        kebiao 已按《义务教育课程标准（2022年版2025年修订）》重新整理：一条标准对应一个学段的一个内容单元，下列要点是课标原文。
                    </p>
                ) : null}

                {/* the entry's heading: its code and place in the left rail, its name large on the right */}
                <div className={styles.head}>
                    <div className={styles.lab}>
                        <code className={styles.code}>{standard.code}</code>
                        <nav className={styles.crumb} aria-label="面包屑">
                            <Link to="/">首页</Link>
                            <Link to={`/subjects/${slug}`}>{subject.subject}</Link>
                            <Link to={`/subjects/${slug}#${standard.stage_code}`}>{stageName}</Link>
                            <Link to={`/concepts/subjects/${slug}`} title={`看${subject.subject}课标的骨架`}>{standard.theme ? `${standard.level1} · ${standard.theme}` : standard.level1}</Link>
                        </nav>
                        {neighbours.total ? <p className={styles.pos}><span>{neighbours.index} / {neighbours.total}</span>{stageName}</p> : null}
                    </div>
                    <header className={styles.con}>
                        <h1 className={`${styles.title} ${[...standard.level2].length > 10 ? styles.titleLong : ''}`}>{standard.level2}</h1>
                        {official ? (
                            <>
                                <p className={styles.statement}>{standard.statement}</p>
                                <p className={styles.statementSource}>
                                    {standard.name_source === 'kebiao' ? '标准名为 kebiao 整理 · ' : ''}
                                    {['标准句为课标原文', standard.statement_section].filter(Boolean).join(' · ')}
                                    {standard.statement_pages?.length ? <>{' · '}<PdfLink code={standard.code} pages={standard.statement_pages}>{pagesLabel(standard.statement_pages)}</PdfLink></> : null}
                                </p>
                            </>
                        ) : (
                            <p className={styles.summary}>
                                <b>{standard.name_source === 'kebiao' ? '标准名和概括为 kebiao 整理' : 'kebiao 概括'}</b>
                                {standard.statement}
                            </p>
                        )}
                    </header>
                </div>

                {/* 概要: the entry's numbers; each jumps to its section */}
                <div className={styles.stats}>
                    <p className={styles.lab}>概要</p>
                    <ul className={styles.con}>
                        <li><a href="#standard-indicators"><b>{pad2(standard.indicators.length)}</b><span>条要点</span></a></li>
                        {books.length ? <li><a href="#standard-textbook-units"><b>{pad2(books.length)}</b><span>本教材在教 · 待核验</span></a></li> : null}
                        {checkTotal ? <li><a href="#standard-indicators"><b>{pad2(checkTotal)}</b><span>道课堂诊断题</span></a></li> : null}
                        {allPages.length ? <li><b>{pageSpan(allPages)}</b><span>课标页码</span></li> : null}
                    </ul>
                </div>

                <Sec
                    id="standard-indicators"
                    labelledBy="indicators-title"
                    label={
                        <>
                            <h2 id="indicators-title">要点 · {standard.indicators.length} 条</h2>
                            <p className={styles.labNote}>
                                要点逐字取自课标原文{gradeLists ? '；课标把这个学段的要点按年级分开列出' : standard.stage === '7-9' && gradesFromBooks ? '；年级标签依据教材章节，没有标签的是 7–9 年级共同要求' : ''}。
                                {hasRevised ? '标「2025 修订」的要点在修订版中有改动，高亮处是修订版新写入的文字。' : ''}
                            </p>
                            {gradeOptions.length > 1 ? (
                                <div className={styles.segment} role="group" aria-label="按年级看要点">
                                    <button type="button" aria-pressed={grade === 0} onClick={() => setGrade(0)}>全部</button>
                                    {gradeOptions.map(g => <button key={g} type="button" aria-pressed={grade === g} onClick={() => setGrade(g)}>{g} 年级</button>)}
                                </div>
                            ) : null}
                            <div className={styles.actions}>
                                <CopyCitationButton standard={standard} subjectName={subject.subject} stageLabel={stage?.label} />
                                <FavoriteButton code={standard.code} showLabel={true} />
                                <details className={styles.more}>
                                    <summary className="btn btn-ghost">更多</summary>
                                    <div className={styles.moreMenu}>
                                        <CopyLinkButton url={shareURL} />
                                        <ShareStandardButton code={standard.code} title={standard.level2} />
                                        <Link className={styles.badge} rel="nofollow" to={`/lesson-plan?mode=topic&subject=${encodeURIComponent(slug === 'arts' ? '艺术（音乐、美术等）' : subject.subject)}&grade=${(standard.grades || [])[0] || ''}&topic=${encodeURIComponent(standard.level2)}&codes=${standard.code}`}>用这条起草教案</Link>
                                        <CopyPromptButton standard={standard} subjectName={subject.subject} />
                                    </div>
                                </details>
                            </div>
                        </>
                    }
                >
                    {indicatorGroups.map(group => (
                        <Fragment key={group.key}>
                            {group.head ? <h3 className={styles.listHead}>{group.head}</h3> : null}
                            <ol className={styles.indicators}>
                                {group.items.map(item => (
                                    <Indicator
                                        key={item.code}
                                        item={item}
                                        dimmed={grade > 0 && item.grades?.length > 0 && !item.grades.includes(grade)}
                                        targeted={item.code === target}
                                        subjectName={subject.subject}
                                        checks={checkCounts[item.code]?.length || 0}
                                        presentTo={checkCounts[item.code]?.length ? presentHref(checkCounts[item.code].slice(0, 30), { title: standard.level2, back: `/standards/${standard.code}` }) : ''}
                                        gradeHeaded={Boolean(gradeLists)}
                                        labelHeaded={Boolean(labelLists)}
                                    />
                                ))}
                            </ol>
                        </Fragment>
                    ))}
                </Sec>

                <OfficialList title={sectionOf(standard.intro, '学习任务群说明')} items={standard.intro} id="standard-intro" code={standard.code} />
                <OfficialList title={sectionOf(standard.requirements, '学业要求')} items={standard.requirements} id="standard-requirements" code={standard.code} />
                <OfficialList title={sectionOf(standard.guidance, '教学提示')} items={standard.guidance} id="standard-guidance" code={standard.code} />

                {standard.examples.length ? (
                    <Sec id="standard-examples" label={<><h2>表现示例</h2><p className={styles.labNote}>kebiao 早先整理的条目，概括了本单元的学习表现，不是课标原文</p></>}>
                        <ul className={styles.exampleList}>
                            {standard.examples.map(example => <li key={example.from}>{example.text}<small>原 {example.from}</small></li>)}
                        </ul>
                    </Sec>
                ) : null}

                <TextbookLine code={standard.code} data={lessonData} list={books} />
                <StandardChecks standard={standard} counts={checkCounts} />
                <Platforms subjectSlug={slug} standard={standard} />
                <LearningResources ids={standard.learning_resource_ids || []} legacyCodes={standard.legacy_codes || []} />

                <nav className={styles.neighbours} aria-label="同学段的标准">
                    {neighbours.prev ? <Link to={`/standards/${neighbours.prev.code}`} rel="prev"><small>上一条</small>{neighbours.prev.level2}</Link> : <span />}
                    {neighbours.total ? <Link to={`/subjects/${slug}#${standard.stage_code}`} className={styles.neighbourIndex}>{stage?.label} · 第 {neighbours.index} / {neighbours.total} 条</Link> : null}
                    {neighbours.next ? <Link to={`/standards/${neighbours.next.code}`} rel="next"><small>下一条</small>{neighbours.next.level2}</Link> : <span />}
                </nav>

                <footer className={styles.footnote}>
                    <p>{subject.source_note}</p>
                    <p>页码为修订版扫描件页码；点页码可打开 2022 年版官方 PDF 的对应位置（修订版改过的句子以修订版为准，个别页可能差一页）。标「识别存疑」或「表格重建」的文字由扫描件识别整理，请以官方 PDF 为准。</p>
                </footer>
            </div>
        </article>
    )
}
