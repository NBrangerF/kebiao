// Within one subject, every standard should be the same kind of unit and every 要点 the same kind of item
// (docs/STANDARDS_METHOD_V2.md §5). 2026-12: 信息科技 and 体育 had a few standards with everything packed into
// their 要点; these rules catch that shape when a subject is built.
//   size   — a standard has at most MAX 要点; more means the unit is a level too coarse for the subject
//   kind   — the 要点 of one standard come from one 课标 section (内容要求, 学业要求 …)
//   stages — each kind of 要点 the subject uses appears in every one of its 学段, so 1–6 and 7–9 are cut the same way
//   thin   — at most a quarter of a subject's standards have a single 要点 (warning: the unit may be a level too fine)
// A finding listed in docs/data/v2/level-exceptions.tsv (rule, code or slug, reason) is reported as known, not as an error.
import { existsSync, readFileSync } from 'node:fs'

export const MAX_INDICATORS = 12

const exceptionFile = 'docs/data/v2/level-exceptions.tsv'

export function loadLevelExceptions() {
    if (!existsSync(exceptionFile)) return new Map()
    return new Map(readFileSync(exceptionFile, 'utf8').split('\n').filter(l => l.trim() && !l.startsWith('#')).map(l => l.split('\t')).map(([rule, key, reason]) => [`${rule}|${key}`, reason || '']))
}

// → { errors, warnings, known } for one subject's standards
export function checkLevels(slug, standards, exceptions = loadLevelExceptions()) {
    const found = []
    for (const s of standards) {
        if (s.indicators.length > MAX_INDICATORS) found.push(['size', s.code, `${s.code}: ${s.indicators.length} 要点 (more than ${MAX_INDICATORS})`])
        const kinds = [...new Set(s.indicators.map(i => i.section || '?'))]
        if (kinds.length > 1) found.push(['kind', s.code, `${s.code}: 要点 from ${kinds.join(' + ')}`])
    }
    const stages = [...new Set(standards.map(s => s.stage))]
    const kindStages = new Map()
    for (const s of standards) for (const i of s.indicators) {
        const k = i.section || '?'
        if (!kindStages.has(k)) kindStages.set(k, new Set())
        kindStages.get(k).add(s.stage)
    }
    for (const [k, st] of kindStages) if (st.size < stages.length) found.push(['stages', slug, `${slug}: 要点 from ${k} only in ${[...st].join(', ')} (the subject has ${stages.join(', ')})`])
    const thin = standards.filter(s => s.indicators.length === 1).length
    const thinFinding = thin * 4 > standards.length ? ['thin', slug, `${slug}: ${thin} of ${standards.length} standards have a single 要点`] : null

    const out = { errors: [], warnings: [], known: [] }
    for (const [rule, key, text] of found) (exceptions.has(`${rule}|${key}`) ? out.known : out.errors).push(text)
    if (thinFinding) (exceptions.has(`thin|${slug}`) ? out.known : out.warnings).push(thinFinding[2])
    return out
}
