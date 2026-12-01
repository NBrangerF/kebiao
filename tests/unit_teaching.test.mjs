import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasUnitTeaching, unitTeaching } from '../src/features/textbooks/unitTeaching.js'
import { textbookUnitMeta } from '../src/seo/pageMeta.js'

const points = new Map([
    ['MA-S4-GG-03.13', { text: '探索勾股定理及其逆定理。', title: '三角形', pages: [68] }],
    ['MA-S4-NA-05.1', { text: '理解不等式的意义。', title: '不等式', pages: [60] }]
])
const toc = [
    { entry_id: 'ch20', parent_id: null, title: '第二十章 勾股定理' },
    { entry_id: 'u1', parent_id: 'ch20', title: '20.1 勾股定理及其应用' },
    { entry_id: 'u2', parent_id: 'ch20', title: '小结' }
]
const goals = text => ({ items: [[text, ['MA-S4-GG-03.13'], '探索勾股定理', '']] })
const lesson = (id, unit_id, title, chapter, code, text) => ({ id, unit_id, title, chapters: chapter ? [chapter] : [], align: [[code, 'T', '原话', 'book', 31]], goals: goals(text) })
const record = {
    lessons: [
        lesson('a', 'u1', '20.1　勾股定理及其应用', '第二十章　勾股定理', 'MA-S4-GG-03.13', '能用勾股定理求边长'),
        // another chapter's lesson that its page number put on this unit
        lesson('b', 'u1', '不等式的性质', '第十一章　不等式', 'MA-S4-NA-05.1', '别的课的目标'),
        lesson('c', 'u2', '小结', '第十一章　不等式', 'MA-S4-NA-05.1', '别的章的小结')
    ]
}
const book = { title: '数学8年级下册', subject_slug: 'math', edition_name: '人教版' }

test('only 人教版 数学 leads with 课标要求 and 教学目标', () => {
    assert.equal(hasUnitTeaching(book), true)
    assert.equal(hasUnitTeaching({ ...book, edition_name: '北师大版' }), false)
    assert.equal(hasUnitTeaching({ ...book, subject_slug: 'physics' }), false)
})

test('a lesson of another chapter is left out', () => {
    const own = unitTeaching(toc[1], toc, record, points)
    assert.deepEqual(own.taught.map(point => point.code), ['MA-S4-GG-03.13'])
    assert.deepEqual(own.withGoals.map(item => item.id), ['a'])
    assert.equal(own.withGoals[0].name, null)
    assert.equal(unitTeaching(toc[2], toc, record, points), null)
})

test('a chapter lists what its lessons teach', () => {
    const chapter = unitTeaching(toc[0], toc, record, points)
    assert.deepEqual(chapter.children.map(child => [child.entry_id, child.taught.map(point => point.code)]), [['u1', ['MA-S4-GG-03.13']]])
})

test('the title says what the page answers, and only that', () => {
    const unit = { ...toc[1], printed_page: '23' }
    const teaching = unitTeaching(unit, toc, record, points)
    assert.equal(textbookUnitMeta(unit, book, teaching).title, '勾股定理及其应用：课标要求与教学目标 · 人教版数学八年级下册（第 23 页） | kebiao 课标')
    assert.equal(textbookUnitMeta(unit, book, { ...teaching, withGoals: [] }).title, '勾股定理及其应用：课标要求 · 人教版数学八年级下册（第 23 页） | kebiao 课标')
    assert.equal(textbookUnitMeta(unit, book).title, '20.1 勾股定理及其应用（第 23 页） · 数学8年级下册（人教版） | kebiao 课标')
})
