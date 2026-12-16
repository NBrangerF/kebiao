#!/usr/bin/env node
// Builds the WorkBuddy connector, skill and expert zips from docs/ai/workbuddy plus a snapshot of the 课标 要点.
// The kebiao connector (docs/ai/workbuddy/connector) is its own asset. The expert declares no MCP dependency:
// it uses the connector's tools when a teacher has connected it, else reads kebiao over curl/WebFetch,
// with references/standards-*.md as the offline copy.
// Usage: node scripts/ai/build_workbuddy_packages.mjs [--out <dir>]   (needs `zip` on PATH)
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const args = process.argv.slice(2)
const OUT = resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : join(ROOT, 'output/workbuddy'))
const SRC = join(ROOT, 'docs/ai/workbuddy')
const BUILD = join(OUT, 'build')
const SITE = 'https://www.kebiao.org'

rmSync(BUILD, { recursive: true, force: true })
mkdirSync(BUILD, { recursive: true })

// ---- 要点 snapshot: one Markdown file per subject ----
function standardsReferences(dir) {
    mkdirSync(dir, { recursive: true })
    const subjectsDir = join(ROOT, 'public/data/v2/by_subject')
    const manifest = JSON.parse(readFileSync(join(ROOT, 'public/data/v2/manifest.json'), 'utf8'))
    const index = []
    for (const file of readdirSync(subjectsDir).filter(f => f.endsWith('.json')).sort()) {
        const data = JSON.parse(readFileSync(join(subjectsDir, file), 'utf8'))
        const stageLabel = code => data.stages?.find(st => st.stage_code === code)?.label || code
        const pages = list => (list?.length ? `（课标第 ${list.join('、')} 页）` : '')
        const lines = [
            `# ${data.subject}课程标准要点（${data.source_version}）`,
            '',
            `打包时的快照，共 ${data.standards.length} 条标准。原文一字不改；最新版和教材对应以 ${SITE}/subjects/${data.subject_slug} 为准。`,
            ''
        ]
        for (const s of data.standards) {
            lines.push(`## ${s.code} ${s.title || s.level2}`)
            lines.push(`${s.level1} · ${stageLabel(s.stage_code)} · ${SITE}/standards/${s.code}`)
            lines.push(`标准${s.statement_source === 'official' ? '（课标原文）' : '（kebiao 整理）'}：${s.statement}`)
            for (const item of s.indicators) lines.push(`- ${item.code} ${item.text}${pages(item.pages)}${item.check?.status === 'revised' ? '【2025 修订有改动】' : ''}`)
            lines.push('')
        }
        writeFileSync(join(dir, `standards-${data.subject_slug}.md`), lines.join('\n'))
        index.push(`- ${data.subject}（${data.subject_slug}）：${data.standards.length} 条标准 → standards-${data.subject_slug}.md`)
    }
    writeFileSync(join(dir, 'standards-index.md'), [
        `# 课标要点快照（${manifest.source_version}）`,
        '',
        `${manifest.totals.subjects} 门学科、${manifest.totals.standards} 条标准、${manifest.totals.indicators} 条要点，按学科一个文件；打包日期 ${new Date().toISOString().slice(0, 10)}。`,
        '编码规则：MA-S3-NA-01 = 数学 · 第三学段 · 数与运算 · 第 1 条；MA-S3-NA-01.3 = 它的第 3 条要点。',
        `只在联网查不到时用；最新数据、教材逐课对应和课堂诊断题请用 ${SITE} 的接口。`,
        '',
        ...index,
        ''
    ].join('\n'))
}

function zipDir(parent, name, zipPath, extra = []) {
    rmSync(zipPath, { force: true })
    execFileSync('zip', ['-qrX', zipPath, name, '-x', '*.DS_Store', ...extra], { cwd: parent })
    return statSync(zipPath).size
}

// ---- skill ----
const skillName = 'kebiao-lesson-prep'
const skillDir = join(BUILD, 'skill', skillName)
cpSync(join(SRC, 'skill', skillName), skillDir, { recursive: true })
rmSync(join(skillDir, 'icon.svg'), { force: true })
// WorkBuddy skill packages allow only root/folder/file, so the snapshot sits flat in references/
standardsReferences(join(skillDir, 'references'))
const skillZip = join(OUT, `workbuddy-skill-${skillName}.zip`)
const tooDeep = execFileSync('find', ['.', '-mindepth', '3', '-type', 'd'], { cwd: skillDir, encoding: 'utf8' }).trim()
if (tooDeep) throw new Error(`skill has folders below the second level: ${tooDeep}`)
const skillSize = zipDir(join(BUILD, 'skill'), skillName, skillZip)

// ---- expert: its own files plus the same skill ----
const expertName = 'kebiao-lesson-coach'
const expertDir = join(BUILD, 'expert', expertName)
cpSync(join(SRC, 'expert', expertName), expertDir, { recursive: true })
cpSync(skillDir, join(expertDir, 'skills', skillName), { recursive: true })
const expertZip = join(OUT, `workbuddy-expert-${expertName}.zip`)
for (const required of ['.codebuddy-plugin/plugin.json', `agents/${expertName}.md`, 'avatars/expert.png', 'README.md']) {
    if (!existsSync(join(expertDir, required))) throw new Error(`expert is missing ${required}`)
}
const expertSize = zipDir(join(BUILD, 'expert'), expertName, expertZip, ['-x', '*/avatars/expert.svg'])

// ---- connector: the folder as it is, checked against open.workbuddy.cn/docs/connector ----
const connectorName = 'kebiao'
const connectorSrc = join(SRC, 'connector', connectorName)
const meta = JSON.parse(readFileSync(join(connectorSrc, 'connector-meta.json'), 'utf8'))
const servers = JSON.parse(readFileSync(join(connectorSrc, 'mcp.json'), 'utf8')).mcpServers
const chars = text => [...String(text || '')].length
const problems = [
    ...['name', 'name_en', 'description', 'description_zh', 'description_en', 'source', 'examples_zh', 'examples_en'].filter(key => !meta[key] || !meta[key].length).map(key => `connector-meta.json 缺少 ${key}`),
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(meta.source || '') ? '' : 'source 要用小写字母、数字和连字符',
    chars(meta.name) >= 2 && chars(meta.name) <= 20 ? '' : 'name 要 2–20 个字符',
    ...['description_zh', 'description_en'].map(key => (chars(meta[key]) >= 20 && chars(meta[key]) <= 100 ? '' : `${key} 要 20–100 个字符（现在 ${chars(meta[key])}）`)),
    ...['examples_zh', 'examples_en'].map(key => (meta[key]?.length >= 2 && meta[key]?.length <= 5 ? '' : `${key} 要 2–5 个`)),
    /^\d+\.\d+\.\d+$/u.test(meta.version || '') ? '' : 'version 要写成 1.2.3 这样',
    Object.keys(servers || {}).length === 1 && servers[meta.source] ? '' : 'mcp.json 只能有一个 Server，key 与 source 相同',
    servers?.[meta.source]?.type === 'streamableHttp' ? '' : 'mcp.json 的 type 要写 streamableHttp',
    String(servers?.[meta.source]?.url || '').startsWith('https://') ? '' : 'mcp.json 的地址要用 HTTPS',
    existsSync(join(connectorSrc, 'icon.svg')) || existsSync(join(connectorSrc, 'icon.png')) ? '' : '缺少 icon.svg 或 icon.png',
    ...readdirSync(join(connectorSrc, 'skills')).filter(name => !name.startsWith('.')).map(name => (existsSync(join(connectorSrc, 'skills', name, 'SKILL.md')) && /^---\nname: [a-z0-9-]+\ndescription: .+\n/u.test(readFileSync(join(connectorSrc, 'skills', name, 'SKILL.md'), 'utf8')) ? '' : `skills/${name}/SKILL.md 缺少 name 或 description`))
].filter(Boolean)
if (problems.length) throw new Error(`connector: ${problems.join('；')}`)
cpSync(connectorSrc, join(BUILD, 'connector', connectorName), { recursive: true })
const connectorZip = join(OUT, `workbuddy-connector-${connectorName}.zip`)
const connectorSize = zipDir(join(BUILD, 'connector'), connectorName, connectorZip)

const mb = n => `${(n / 1024 / 1024).toFixed(2)} MB`
console.log(`connector ${connectorZip}  ${(connectorSize / 1024).toFixed(1)} KB  (version ${meta.version})`)
console.log(`skill  ${skillZip}  ${mb(skillSize)}  (limit 3 MB)`)
console.log(`expert ${expertZip}  ${mb(expertSize)}  (limit 20 MB)`)
if (skillSize > 3 * 1024 * 1024) throw new Error('skill zip is over 3 MB')
