import path from "node:path";
import type { CommandFactory } from "./command.js";
import { simpleHash } from "./utils/simple-hash.js";
import { stringify, parse } from "superjson";
import { type FileHandle, type FileSystemDep } from "./utils/file-system.js";
import { err, ok, type Result } from "./utils/result.js";
import type { Prevayler } from "./prevayler.js";
import type { TimeDep } from "./utils/time.js";

function serializeState<S>(state: S): string {
  return stringify(state);
}

function deserializeState<S>(json: string): S {
  return parse(json) as S;
}

type StateWrapper<S> = {
  value: S;
};

async function createJournalBackup(
  journalFilePath: string,
  deps: FileSystemDep,
): Promise<
  Result<
    string,
    { type: "JournalNotFound" | "BackupNotFound" | "BackupCreationFailed" }
  >
> {
  const backup = journalFilePath + ".backup";

  const backupFileExists = await deps.fileSystem.access(backup);
  if (backupFileExists.ok) return ok(backup);

  const journalFileExists = await deps.fileSystem.access(journalFilePath);
  if (!journalFileExists.ok) return err({ type: "JournalNotFound" });

  const renameResult = await deps.fileSystem.rename(journalFilePath, backup);
  if (!renameResult.ok) return err({ type: "BackupCreationFailed" });

  return ok(backup);
}

async function appendAndFlushJournalEntry<T>(
  fd: FileHandle,
  value: T,
): Promise<void> {
  const line = serializeState(value) + "\n";
  await fd.appendFile(line, { encoding: "utf-8" });
  await fd.sync();
}

async function archiveJournalBackup(
  backup: string,
  deps: FileSystemDep & TimeDep,
): Promise<Result<void, Error>> {
  const archivedBackup = `${backup}-${deps.time.now()}`;

  const canRename = await deps.fileSystem.rename(backup, archivedBackup);
  if (!canRename.ok) {
    return canRename;
  }

  return ok();
}

async function restoreJournal<S>(
  commands: CommandFactory<S, unknown>[],
  stateWrapper: StateWrapper<S>,
  journalFileName: string,
  deps: FileSystemDep,
): Promise<Result<void, Error>> {
  const fileExists = await deps.fileSystem.access(journalFileName);
  if (!fileExists.ok) {
    return err(
      Error(`Journal file not found: ${journalFileName}`, {
        cause: fileExists.error,
      }),
    );
  }

  const content = await deps.fileSystem.readFile(journalFileName, {
    encoding: "utf8",
  });
  if (!content.ok) {
    return err(
      Error(`Failed to read journal file: ${journalFileName}`, {
        cause: content.error,
      }),
    );
  }
  const lines = content.value.split("\n").filter((line) => line.trim() !== "");

  if (lines.length === 0) return ok();

  const [prevState, ...withoutFirstLineWithState] = lines;

  if (prevState) {
    stateWrapper.value = deserializeState<S>(prevState);
  }

  for (const line of withoutFirstLineWithState) {
    if (!line || line.trim() === "") continue;

    const { type, input, stateHash, executionTime } = deserializeState<{
      type: string;
      input: unknown;
      stateHash: string;
      executionTime: Date;
    }>(line);

    const command = commands.find((command) => command._type === type);
    if (!command) {
      throw new Error(`Unknown command type: ${type}`);
    }
    const newState = command(input).dispatch(stateWrapper.value, executionTime);

    if (simpleHash(newState) !== stateHash) {
      console.warn(
        "Inconsistent state detected after restoring event:\n",
        type,
      );
      throw new Error(
        "Inconsistent state detected during event journal replay. " +
          "https://github.com/klauswuestefeld/prevayler-clj/blob/master/reference.md#inconsistent-state-detected",
      );
    }
    stateWrapper.value = newState;
  }

  return ok();
}

async function startNewJournal<S>(
  journalFile: string,
  backupFile: string | null,
  journalFileDescriptorWrapper: StateWrapper<FileHandle | null>,
  state: S,
  deps: FileSystemDep & TimeDep,
): Promise<void> {
  const journalDir = path.dirname(journalFile);
  const journalDirExists = await deps.fileSystem.access(journalDir);
  if (!journalDirExists.ok) {
    await deps.fileSystem.mkdir(journalDir, { recursive: true });
  }

  const fd = await deps.fileSystem.open(journalFile, "a");
  if (!fd.ok) throw fd.error;
  journalFileDescriptorWrapper.value = fd.value;

  await appendAndFlushJournalEntry(journalFileDescriptorWrapper.value, state);

  if (backupFile) {
    const result = await archiveJournalBackup(backupFile, deps);
    if (!result.ok) throw result.error;
  }
}

type Options<State> = {
  commands: CommandFactory<State, any>[];
  initialSystem: State;
  journalDirectory: string;
};

async function resetJournalFileDescriptor(
  journalFileDescriptorWrapper: StateWrapper<FileHandle | null>,
): Promise<void> {
  if (journalFileDescriptorWrapper.value) {
    await journalFileDescriptorWrapper.value.close();
    journalFileDescriptorWrapper.value = null;
  }
}

export async function createPrevayler<State>(
  options: Options<State>,
  deps: FileSystemDep & TimeDep,
): Promise<Prevayler<State>> {
  const stateWrapper = { value: options.initialSystem };
  const journalFileDescriptorWrapper: StateWrapper<FileHandle | null> = {
    value: null,
  };

  const journalFilePath = path.join(options.journalDirectory, "journal.log");

  const backupFileNameResult = await createJournalBackup(journalFilePath, deps);

  if (
    !backupFileNameResult.ok &&
    backupFileNameResult.error.type !== "JournalNotFound"
  )
    throw backupFileNameResult.error;

  if (backupFileNameResult.ok) {
    const restoreResult = await restoreJournal(
      options.commands,
      stateWrapper,
      backupFileNameResult.value,
      deps,
    );
    if (!restoreResult.ok) throw restoreResult.error;
  }

  await startNewJournal(
    journalFilePath,
    backupFileNameResult.ok ? backupFileNameResult.value : null,
    journalFileDescriptorWrapper,
    stateWrapper.value,
    deps,
  );

  return {
    getState: () => stateWrapper.value,
    getTimestamp: () => deps.time.now(),
    dispatch: async (command) => {
      const executionTime = new Date(deps.time.now());
      const currentState = stateWrapper.value;
      let newState = await command.dispatch(currentState, executionTime);

      if (newState !== currentState) {
        if (journalFileDescriptorWrapper.value === null) {
          throw new Error("Prevayler is closed. Cannot handle event.");
        }

        const stateHash = simpleHash(newState);

        await appendAndFlushJournalEntry(journalFileDescriptorWrapper.value, {
          type: command.type,
          input: command.input,
          stateHash,
          executionTime,
        });

        stateWrapper.value = newState;
      }
    },
    createSnapshot: async () => {
      if (!journalFileDescriptorWrapper.value)
        throw new Error("Journal file not open");

      await resetJournalFileDescriptor(journalFileDescriptorWrapper);

      const backupFileNameResult = await createJournalBackup(
        journalFilePath,
        deps,
      );

      if (!backupFileNameResult.ok) throw backupFileNameResult.error;

      await startNewJournal(
        journalFilePath,
        backupFileNameResult.value,
        journalFileDescriptorWrapper,
        stateWrapper.value,
        deps,
      );
    },
    close: async () => {
      await resetJournalFileDescriptor(journalFileDescriptorWrapper);
    },
  };
}
