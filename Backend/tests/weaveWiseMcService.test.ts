/**
 * Run: npm run test:weave-wise
 * (node's built-in runner; this backend has no test framework of its own.)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeCode,
    parseMasterLists,
    folderName,
    imageKey,
    safeFileName,
    WEAVE_WISE_SHEETS,
} from '../src/services/weaveWiseMcService';

test('normalizeCode trims, upper-cases and collapses spaces', () => {
    assert.equal(normalizeCode(' ralph '), 'RALPH');
    assert.equal(normalizeCode('od_t&d'), 'OD_T&D');
    assert.equal(normalizeCode('a   b'), 'A B');
    assert.equal(normalizeCode(null), '');
    assert.equal(normalizeCode(42), '42');
});

test('parseMasterLists de-duplicates, keeps sheet order, and skips the sheet title', () => {
    const r = parseMasterLists({
        [WEAVE_WISE_SHEETS.MAJ_CAT]: ['M_TEES_HS', 'IB_JEANS', 'm_tees_hs'],
        [WEAVE_WISE_SHEETS.WEAVE]: ['WEAVE01', 'TNCL', 'RALPH ', 'TNCL', 'INT'],
        [WEAVE_WISE_SHEETS.MVGR]: ['PRT_ABST', 'SLD', 'OD_T&D'],
    });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.lists.MAJ_CAT, ['M_TEES_HS', 'IB_JEANS']);
    assert.deepEqual(r.lists.WEAVE, ['TNCL', 'RALPH', 'INT']);
    assert.deepEqual(r.lists.MVGR, ['PRT_ABST', 'SLD', 'OD_T&D']);
    assert.deepEqual(r.duplicates, { MAJ_CAT: ['M_TEES_HS'], WEAVE: ['TNCL'], MVGR: [] });
});

test('parseMasterLists reports a missing or empty sheet', () => {
    const r = parseMasterLists({ [WEAVE_WISE_SHEETS.MAJ_CAT]: ['M_TEES_HS'], [WEAVE_WISE_SHEETS.WEAVE]: [] });
    assert.equal(r.errors.length, 2);
    assert.match(r.errors[0], /WEAVE01/);
    assert.match(r.errors[1], /MVGR02/);
});

test('parseMasterLists rejects a code that would break the folder path', () => {
    const r = parseMasterLists({
        [WEAVE_WISE_SHEETS.MAJ_CAT]: ['M_TEES/HS', 'M_TEES_HS'],
        [WEAVE_WISE_SHEETS.WEAVE]: ['INT'],
        [WEAVE_WISE_SHEETS.MVGR]: ['SLD\\X', 'SLD'],
    });
    assert.equal(r.errors.length, 2);
    assert.match(r.errors[0], /M_TEES\/HS/);
});

test('folderName and imageKey follow weave-wise-mc/<MAJ_CAT>/<WEAVE>-<MVGR>-<MAJ_CAT>/<file>', () => {
    assert.equal(folderName('INT', 'PRT_ABST', 'M_TEES_HS'), 'INT-PRT_ABST-M_TEES_HS');
    const key = imageKey('M_TEES_HS', 'INT', 'PRT_ABST', 'front view.JPG', 'ab12cd34', new Date('2026-12-07T10:00:00Z'));
    assert.equal(key, 'weave-wise-mc/M_TEES_HS/INT-PRT_ABST-M_TEES_HS/20261207100000-ab12cd34-front_view.jpg');
});

test('safeFileName keeps a readable name and drops path parts and odd characters', () => {
    assert.equal(safeFileName('C:\\photos\\My Shirt (1).PNG'), 'My_Shirt_1.png');
    assert.equal(safeFileName('../../etc/passwd'), 'passwd');
    assert.equal(safeFileName('.jpg'), 'image.jpg');
    assert.equal(safeFileName(''), 'image');
});
