// What a textbook unit page says first: the 课标 要点 its lessons teach and their 课堂学习目标. Shared by the prerender
// script and the React page, so both say the same. Pilot: 人教版 数学 only.
import { alignmentUnits, lessonKey } from './alignmentModel.js'

export const hasUnitTeaching = book => book?.subject_slug === 'math' && book?.edition_name === '人教版'

// 「第二十章　勾股定理」「七、复习与关联」「1 四则运算」→ the bare name
const bare = title => lessonKey(String(title || '')
    .replace(/^[\u2605*\s]+/u, '')
    .replace(/^(?:第[一二三四五六七八九十]+[章单元]+|[一二三四五六七八九十]+(?=[、\s])|\d+(?:\.\d+)*[.．]?(?=\s))[、\s]*/u, ''))
    .replace(/与/gu, '和')

/**
 * A lesson is placed on a unit by its page, which sometimes puts it on the wrong one (every chapter's 小结 on the first
 * chapter's): its chapter must be the unit's, and its title must not be another unit's.
 * points: pointIndex(subject). Returns null when the unit has nothing to show.
 */
export function unitTeaching(unit, toc, record, points) {
    const entryId = unit.entry_id || unit.unit_id
    const byId = new Map(toc.map(entry => [entry.entry_id, entry]))
    const chapterOf = entry => {
        let top = entry
        while (byId.has(top.parent_id)) top = byId.get(top.parent_id)
        return bare(top.title)
    }
    const titles = new Set(toc.map(entry => bare(entry.title)))
    const lessonsOf = entry => alignmentUnits({
        lessons: record.lessons.filter(lesson => {
            if (lesson.unit_id !== entry.entry_id) return false
            const title = bare(lesson.title)
            if (title !== bare(entry.title) && titles.has(title)) return false
            return lesson.chapters?.length ? bare(lesson.chapters[0]) === chapterOf(entry) : title === bare(entry.title)
        })
    }).flatMap(group => group.lessons)
    const known = lessons => lessons.flatMap(lesson => lesson.rows).filter(row => points.has(row[0]))

    const own = byId.get(entryId)
    if (!own) return null
    const lessons = lessonsOf(own)
    const rows = new Map()
    for (const row of known(lessons)) if (!rows.has(row[0]) || (row[1] === 'T' && rows.get(row[0])[1] === 'P')) rows.set(row[0], row)
    const pick = relation => [...rows.values()].filter(row => row[1] === relation)
        .map(([code, , quote, source, page]) => ({ code, ...points.get(code), quote, source, page }))
    const taught = pick('T')
    const touched = pick('P')
    // the platform may list one lesson twice (「3.1 列代数式」「列代数式」); a lesson is named when the page's title does not name it
    const numberless = title => title.replace(/^\d+(?:\.\d+)+\s*/u, '')
    const listed = lessons.filter(lesson => lesson.goals?.items?.length)
        .filter((lesson, index, all) => all.findIndex(item => numberless(item.title) === numberless(lesson.title)) === index)
    const withGoals = listed.map(({ id, title, goals }) => ({ id, goals, name: listed.length > 1 || bare(title) !== bare(own.title) ? title : null }))
    const children = toc.filter(entry => entry.parent_id === entryId).map(entry => ({
        entry_id: entry.entry_id,
        title: entry.title,
        taught: [...new Set(known(lessonsOf(entry)).filter(row => row[1] === 'T').map(row => row[0]))].map(code => ({ code, ...points.get(code) }))
    })).filter(entry => entry.taught.length)
    return taught.length || touched.length || children.length || withGoals.length ? { taught, touched, withGoals, children } : null
}
