import './DOMDiffTests.js';
import { DOMDiff } from '../modules/utils/DOMDiff.js';

test('reconciles a controlled attendance checkbox after changing dates', () => {
    const row = document.createElement('div');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('data-controlled-checked', '');
    row.appendChild(checkbox);
    const nextDateRow = row.cloneNode(true);

    checkbox.checked = true;
    checkbox.defaultChecked = true;
    DOMDiff.patchSelf(row, nextDateRow);
    expect(row.firstElementChild).toBe(checkbox);
    expect(checkbox.checked).toBe(false);
});
