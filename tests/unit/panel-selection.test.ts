import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
	getSelectionActionEligibility,
	getSelectionShortcutAction,
	resolveContextMenuTargets,
} from '../../src/panel/panel-selection.js'

describe('panel selection helpers', () => {
	it('computes selection action eligibility from selected task states', () => {
		assert.deepEqual(getSelectionActionEligibility([]), {
			canStart: false,
			canPause: false,
			canRemove: false,
		})

		assert.deepEqual(getSelectionActionEligibility([{ state: 'completed' }]), {
			canStart: false,
			canPause: false,
			canRemove: true,
		})

		assert.deepEqual(getSelectionActionEligibility([{ state: 'paused' }]), {
			canStart: true,
			canPause: false,
			canRemove: true,
		})

		assert.deepEqual(getSelectionActionEligibility([{ state: 'failed' }]), {
			canStart: true,
			canPause: false,
			canRemove: true,
		})

		assert.deepEqual(getSelectionActionEligibility([{ state: 'downloading' }]), {
			canStart: false,
			canPause: true,
			canRemove: true,
		})

		assert.deepEqual(getSelectionActionEligibility([{ state: 'queued' }]), {
			canStart: false,
			canPause: true,
			canRemove: true,
		})

		assert.deepEqual(getSelectionActionEligibility([{ state: 'saving' }]), {
			canStart: false,
			canPause: false,
			canRemove: true,
		})

		assert.deepEqual(
			getSelectionActionEligibility([{ state: 'paused' }, { state: 'downloading', canResume: false }]),
			{
				canStart: true,
				canPause: true,
				canRemove: true,
			}
		)
	})

	it('resolves context menu targets for multi-selection vs single task', () => {
		const a = { id: 1 }
		const b = { id: 2 }
		const c = { id: 3 }

		assert.deepEqual(resolveContextMenuTargets(null, [a, b]), [])
		assert.deepEqual(resolveContextMenuTargets(a, []), [a])
		assert.deepEqual(resolveContextMenuTargets(a, [a]), [a])
		assert.deepEqual(resolveContextMenuTargets(c, [a, b]), [c])
		assert.deepEqual(resolveContextMenuTargets(b, [a, b]), [a, b])
	})

	it('guards Ctrl/Cmd+A and Escape shortcuts against inputs, history popover, and edit modal', () => {
		const base = {
			key: 'a',
			ctrlKey: true,
			metaKey: false,
			altKey: false,
			shiftKey: false,
			enableTaskSelection: true,
			hasSelection: true,
			isEditModalOpen: false,
			isEditableTarget: false,
			isFilterInputFocused: false,
			isFilterHistoryOpen: false,
		}

		assert.equal(getSelectionShortcutAction(base), 'select-all')
		assert.equal(getSelectionShortcutAction({ ...base, ctrlKey: false, metaKey: true, key: 'A' }), 'select-all')
		assert.equal(getSelectionShortcutAction({ ...base, enableTaskSelection: false }), null)
		assert.equal(getSelectionShortcutAction({ ...base, isEditModalOpen: true }), null)
		assert.equal(getSelectionShortcutAction({ ...base, isEditableTarget: true }), null)
		assert.equal(getSelectionShortcutAction({ ...base, altKey: true }), null)
		assert.equal(getSelectionShortcutAction({ ...base, shiftKey: true }), null)

		const esc = { ...base, key: 'Escape', ctrlKey: false, metaKey: false }
		assert.equal(getSelectionShortcutAction(esc), 'clear-selection')
		assert.equal(getSelectionShortcutAction({ ...esc, hasSelection: false }), null)
		assert.equal(getSelectionShortcutAction({ ...esc, isFilterInputFocused: true }), null)
		assert.equal(getSelectionShortcutAction({ ...esc, isFilterHistoryOpen: true }), null)
		assert.equal(getSelectionShortcutAction({ ...esc, isEditModalOpen: true }), null)
		assert.equal(getSelectionShortcutAction({ ...esc, isEditableTarget: true }), null)
	})
})
