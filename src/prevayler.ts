import type { Command } from "./command.js";

export type Prevayler<S> = {
  /**
   * Executes a command to update the system state
   * The command is logged to the journal
   * Commands must be pure functions to ensure consistency
   */
  dispatch<Input>(command: Command<S, Input>): Promise<void>;
  /**
   * Creates a snapshot of the current state
   * This archives the old journal and starts a new one with the snapshot,
   * which can speed up recovery time
   */
  createSnapshot(): Promise<void>;
  /**
   * create a new timestamp
   */
  getTimestamp(): number;
  /**
   * Returns the current in-memory state
   */
  getState(): S;
  /**
   * Closes the journal file stream
   * The Prevayler instance cannot be used after closing
   */
  close(): Promise<void>;
};
