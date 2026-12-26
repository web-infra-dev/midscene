import type {
  ConversationMessage,
  MessageContent,
} from '@/ai-model/service-caller/types';
import type { RawAssistantOutput, SubGoal } from '@/types';
import { buildSubGoalsText } from '../../prompt/planning/sub-goals-text';
import type { ConversationEntry } from '../../service-caller/types';

export interface ConversationHistoryOptions {
  initialMessages?: ConversationEntry[];
}

export class ConversationHistory {
  private readonly messages: ConversationEntry[] = [];
  private subGoals: SubGoal[] = [];
  private memories: string[] = [];
  private historicalLogs: string[] = [];

  public pendingFeedbackMessage: string;

  constructor(options?: ConversationHistoryOptions) {
    if (options?.initialMessages?.length) {
      this.seed(options.initialMessages);
    }
    this.pendingFeedbackMessage = '';
  }

  resetPendingFeedbackMessageIfExists() {
    if (this.pendingFeedbackMessage) {
      this.pendingFeedbackMessage = '';
    }
  }

  appendMessage(message: ConversationMessage) {
    this.messages.push({ type: 'input-message', message });
  }

  appendModelOutput(output: RawAssistantOutput) {
    this.messages.push({ type: 'model-output', output });
  }

  seed(messages: ConversationEntry[]) {
    this.reset();
    this.messages.push(...messages);
  }

  reset() {
    this.messages.length = 0;
    this.memories.length = 0;
    this.subGoals.length = 0;
    this.historicalLogs.length = 0;
    this.pendingFeedbackMessage = '';
  }

  /**
   * Snapshot the conversation history, and replace the images with text if the number of images exceeds the limit.
   * @param maxImages - The maximum number of images to include in the snapshot. Undefined means no limit.
   * @returns The snapshot of the conversation history.
   */
  snapshot(maxImages?: number): ConversationEntry[] {
    if (maxImages === undefined) {
      return [...this.messages];
    }

    // Copy only the containers we will edit. Cloning the complete history
    // here would copy every base64 screenshot, including those we discard.
    const seen = new Set<MessageContent[]>();
    let entries = [...this.messages];
    let sharedContent = false;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.type !== 'input-message') continue;
      const { content } = entry.message;
      if (!Array.isArray(content)) continue;
      if (seen.has(content)) {
        // Seeded or repeated messages can share an array. Preserve its
        // identity so a replacement is visible at every occurrence.
        entries = structuredClone(this.messages);
        sharedContent = true;
        break;
      }
      seen.add(content);
      const message = { ...entry.message };
      message.content = content.slice();
      entries[i] = { ...entry, message };
    }

    // Newest messages first, left to right within each message.
    let imageCount = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry.type !== 'input-message') continue;
      const { content } = entry.message;
      if (!Array.isArray(content)) continue;
      for (let j = 0; j < content.length; j++) {
        if (content[j].type !== 'image') continue;
        imageCount++;
        if (imageCount > maxImages) {
          content[j] = {
            type: 'text',
            text: '(image ignored due to size optimization)',
          };
        }
      }
    }

    return sharedContent ? entries : structuredClone(entries);
  }

  get length(): number {
    return this.messages.length;
  }

  [Symbol.iterator](): IterableIterator<ConversationEntry> {
    return this.messages[Symbol.iterator]();
  }

  toJSON(): ConversationEntry[] {
    return this.snapshot();
  }

  // Planning sub-goal management methods

  /**
   * Set all sub-goals, replacing any existing ones.
   * Automatically marks the first pending goal as running.
   */
  setSubGoals(subGoals: SubGoal[]): void {
    this.subGoals = subGoals.map((goal) => ({ ...goal }));
    this.markFirstPendingAsRunning();
  }

  /**
   * Merge sub-goals from update-plan-content.
   * Preserves existing descriptions when incoming description is empty.
   *
   * This handles compact XML updates like:
   * <sub-goal index="1" status="finished" />
   */
  mergeSubGoals(subGoals: SubGoal[]): void {
    if (this.subGoals.length === 0) {
      this.setSubGoals(subGoals);
      return;
    }

    const existingByIndex = new Map(
      this.subGoals.map((goal) => [goal.index, goal] as const),
    );

    const mergedSubGoals = subGoals.map((goal) => {
      const existingGoal = existingByIndex.get(goal.index);
      const hasNonEmptyDescription = goal.description.trim().length > 0;

      if (!existingGoal && !hasNonEmptyDescription) {
        return null;
      }

      return {
        ...goal,
        description:
          hasNonEmptyDescription || !existingGoal
            ? goal.description
            : existingGoal.description,
      };
    });

    const validSubGoals = mergedSubGoals.filter((goal) => goal !== null);
    if (validSubGoals.length === 0) {
      return;
    }

    this.setSubGoals(validSubGoals);
  }

  /**
   * Update a single sub-goal by index.
   * Clears logs if status or description actually changes.
   * @returns true if the sub-goal was found and updated, false otherwise
   */
  updateSubGoal(
    index: number,
    updates: Partial<Omit<SubGoal, 'index'>>,
  ): boolean {
    const goal = this.subGoals.find((g) => g.index === index);
    if (!goal) {
      return false;
    }

    let changed = false;

    if (updates.status !== undefined && updates.status !== goal.status) {
      goal.status = updates.status;
      changed = true;
    }
    if (
      updates.description !== undefined &&
      updates.description !== goal.description
    ) {
      goal.description = updates.description;
      changed = true;
    }

    if (changed) {
      goal.logs = [];
    }

    return true;
  }

  /**
   * Mark the first pending sub-goal as running.
   * Clears logs since status changes.
   */
  markFirstPendingAsRunning(): void {
    const firstPending = this.subGoals.find((g) => g.status === 'pending');
    if (firstPending) {
      firstPending.status = 'running';
      firstPending.logs = [];
    }
  }

  /**
   * Mark a sub-goal as finished.
   * Automatically marks the next pending goal as running.
   * @returns true if the sub-goal was found and updated, false otherwise
   */
  markSubGoalFinished(index: number): boolean {
    const result = this.updateSubGoal(index, { status: 'finished' });
    if (result) {
      this.markFirstPendingAsRunning();
    }
    return result;
  }

  /**
   * Mark all sub-goals as finished.
   * Clears logs for any goal whose status actually changes.
   */
  markAllSubGoalsFinished(): void {
    for (const goal of this.subGoals) {
      if (goal.status !== 'finished') {
        goal.logs = [];
      }
      goal.status = 'finished';
    }
  }

  /**
   * Append a log entry to the currently running sub-goal.
   * The log describes an action performed while working on the sub-goal.
   */
  appendSubGoalLog(log: string): void {
    if (!log) {
      return;
    }
    const runningGoal = this.subGoals.find((g) => g.status === 'running');
    if (runningGoal) {
      if (!runningGoal.logs) {
        runningGoal.logs = [];
      }
      runningGoal.logs.push(log);
    }
  }

  /**
   * Convert sub-goals to text representation.
   * Includes actions performed (logs) for the current sub-goal.
   */
  subGoalsToText(): string {
    return buildSubGoalsText(this.subGoals);
  }

  // Historical log management methods (used in non-deepThink mode)

  /**
   * Append a log entry to the historical logs list.
   * Used in non-deepThink mode to track executed steps across planning rounds.
   */
  appendHistoricalLog(log: string): void {
    if (log) {
      this.historicalLogs.push(log);
    }
  }

  /**
   * Convert historical logs to text representation.
   * Provides context about previously executed steps to the model.
   */
  historicalLogsToText(): string {
    if (this.historicalLogs.length === 0) {
      return '';
    }

    const logLines = this.historicalLogs.map((log) => `- ${log}`).join('\n');
    return `Here are the steps that have been executed:\n${logLines}`;
  }

  // Memory management methods

  /**
   * Append a memory to the memories list
   */
  appendMemory(memory: string): void {
    if (memory) {
      this.memories.push(memory);
    }
  }

  /**
   * Get all memories
   */
  getMemories(): string[] {
    return [...this.memories];
  }

  /**
   * Convert memories to text representation
   */
  memoriesToText(): string {
    if (this.memories.length === 0) {
      return '';
    }

    return `Memories from previous steps:\n---\n${this.memories.join('\n---\n')}\n`;
  }

  /**
   * Clear all memories
   */
  clearMemories(): void {
    this.memories.length = 0;
  }

  /**
   * Compress the conversation history if it exceeds the threshold.
   * Removes the oldest messages and replaces them with a single placeholder message.
   * @param threshold - The number of messages that triggers compression.
   * @param keepCount - The number of recent messages to keep after compression.
   * @returns true if compression was performed, false otherwise.
   */
  compressHistory(threshold: number, keepCount: number): boolean {
    if (this.messages.length <= threshold) {
      return false;
    }

    const omittedCount = this.messages.length - keepCount;
    const omittedPlaceholder: ConversationMessage = {
      role: 'user',
      content: `(${omittedCount} previous conversation messages have been omitted)`,
    };

    // Keep only the last `keepCount` messages
    const recentMessages = this.messages.slice(-keepCount);

    // Reset and rebuild with placeholder + recent messages
    this.messages.length = 0;
    this.appendMessage(omittedPlaceholder);
    for (const msg of recentMessages) {
      this.messages.push(msg);
    }

    return true;
  }
}
