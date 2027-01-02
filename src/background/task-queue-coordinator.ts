import {
	parseQueueLimitsOnStartup,
	QueueLimitsSnapshot,
	validateQueueLimitsUpdate,
} from "../common/queue-limits.js";
import { DownloadQueueScheduler, QueueReservation, QueueStartIntent } from "./queue-scheduler.js";
import { S } from "./settings.js";

export interface QueueableTask {
	readonly id: number
	readonly data: { queueOrder?: number, state: string }
	isRemoved(): boolean
	getSubmittedHost(): string | undefined
	dispatchScheduledAttempt(intent: QueueStartIntent, reservation: QueueReservation): void
}

export interface TaskQueueCoordinatorOptions<TTask extends QueueableTask> {
	resolveTask: (taskId: number) => TTask | undefined
	setQueuedState: (task: TTask, queueOrder: number) => void
}

export class TaskQueueCoordinator<TTask extends QueueableTask> {
	private queueLimits: QueueLimitsSnapshot = parseQueueLimitsOnStartup(
		S.simultaneousTasks,
		S.hostDownloadLimits,
	)
	private restoring = true
	private nextQueueOrder = 1
	private storageListenerAttached = false
	private readonly restoredQueue: {
		task: TTask
		intent: QueueStartIntent
		savedOrder?: number
	}[] = []
	private readonly scheduler: DownloadQueueScheduler

	constructor(private readonly options: TaskQueueCoordinatorOptions<TTask>) {
		this.scheduler = new DownloadQueueScheduler({
			limits: this.queueLimits,
			restoring: true,
			onDispatch: (entry, reservation) => {
				const task = this.options.resolveTask(entry.taskId)
				if (!task || task.isRemoved()) {
					this.scheduler.release(entry.taskId, reservation.token)
					return
				}
				task.dispatchScheduledAttempt(entry.intent, reservation)
			},
		})
	}

	isRestoring(): boolean {
		return this.restoring
	}

	isQueued(taskId: number): boolean {
		return this.scheduler.isQueued(taskId)
	}

	recordRestored(task: TTask, intent: QueueStartIntent, savedOrder?: number): void {
		this.restoredQueue.push({ task, intent, savedOrder })
	}

	enqueueWithOrder(task: TTask, intent: QueueStartIntent, queueOrder: number): void {
		if (this.nextQueueOrder <= queueOrder) {
			this.nextQueueOrder = queueOrder + 1
		}
		this.scheduler.enqueue({
			taskId: task.id,
			host: task.getSubmittedHost(),
			intent,
			queueOrder,
		})
	}

	enqueueNext(task: TTask, intent: QueueStartIntent): number | undefined {
		if (this.scheduler.isQueued(task.id)) {
			this.scheduler.drain()
			return undefined
		}
		const queueOrder = this.nextQueueOrder++
		this.scheduler.enqueue({
			taskId: task.id,
			host: task.getSubmittedHost(),
			intent,
			queueOrder,
		})
		return queueOrder
	}

	cancelQueued(task: TTask): void {
		this.scheduler.cancelQueued(task.id)
		if (this.restoring) {
			const index = this.restoredQueue.findIndex(item => item.task === task)
			if (index !== -1) this.restoredQueue.splice(index, 1)
		}
	}

	release(taskId: number, token: symbol): void {
		this.scheduler.release(taskId, token)
	}

	markStopping(taskId: number, token: symbol): void {
		this.scheduler.markStopping(taskId, token)
	}

	updateQueuedHost(taskId: number, host?: string): void {
		this.scheduler.updateQueuedHost(taskId, host)
	}

	onTasksRestored(): void {
		if (!this.restoring) return

		this.queueLimits = parseQueueLimitsOnStartup(S.simultaneousTasks, S.hostDownloadLimits)
		this.scheduler.updateLimits(this.queueLimits)

		if (!this.storageListenerAttached) {
			this.storageListenerAttached = true
			browser.storage.onChanged.addListener((changes, areaName) => {
				if (areaName !== 'local') return
				const hasGlobal = 'simultaneousTasks' in changes
				const hasHostRules = 'hostDownloadLimits' in changes
				if (!hasGlobal && !hasHostRules) return

				const next = validateQueueLimitsUpdate(this.queueLimits, {
					hasGlobal,
					rawGlobal: hasGlobal ? changes.simultaneousTasks.newValue : undefined,
					hasHostRules,
					rawHostRules: hasHostRules ? changes.hostDownloadLimits.newValue : undefined,
				})
				if (!next) {
					console.warn('Ignoring invalid queue limit settings update; keeping previous valid configuration.')
					return
				}
				this.queueLimits = next
				this.scheduler.updateLimits(next)
			})
		}

		let maxOrder = 0
		for (const item of this.restoredQueue) {
			if (item.savedOrder !== undefined && item.savedOrder > maxOrder) {
				maxOrder = item.savedOrder
			}
		}
		this.nextQueueOrder = Math.max(this.nextQueueOrder, maxOrder + 1)

		this.restoredQueue.sort((a, b) => {
			if (a.savedOrder !== undefined && b.savedOrder !== undefined) {
				return a.savedOrder - b.savedOrder || a.task.id - b.task.id
			}
			if (a.savedOrder !== undefined) return -1
			if (b.savedOrder !== undefined) return 1
			return a.task.id - b.task.id
		})

		for (const item of this.restoredQueue) {
			if (item.task.isRemoved()) continue
			const queueOrder = item.savedOrder ?? this.nextQueueOrder++
			if (item.task.data.queueOrder !== queueOrder || item.task.data.state !== 'queued') {
				this.options.setQueuedState(item.task, queueOrder)
			}
			this.scheduler.enqueue({
				taskId: item.task.id,
				host: item.task.getSubmittedHost(),
				intent: item.intent,
				queueOrder,
			})
		}
		this.restoredQueue.length = 0
		this.restoring = false
		this.scheduler.setRestoring(false)
	}
}
