import path from "node:path";
import type { CommandFactory } from "./command.js";
import { simpleHash } from "./utils/simple-hash.js";
import { type FileHandle, type FileSystemDep } from "./utils/file-system.js";
import { err, ok, tryAsync, type Result } from "./utils/result.js";
import type { Prevayler } from "./prevayler.js";
import type { TimeDep } from "./utils/time.js";
import { createSimpleStore, type SimpleStore } from "./utils/simple-store.js";
import type { SerializerDep } from "./utils/serializer.js";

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
  fileHandle: FileHandle,
  value: T,
  deps: SerializerDep,
): Promise<Result<void, Error>> {
  const serializeResult = deps.serializer.serialize(value);
  if (!serializeResult.ok) return serializeResult;

  const line = serializeResult.value + "\n";

  const appendResult = await fileHandle.appendFile(line, { encoding: "utf-8" });
  if (!appendResult.ok) return appendResult;

  const syncResult = await fileHandle.sync();
  if (!syncResult.ok) return syncResult;

  return ok();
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
  stateStore: StateStore<S>,
  journalFileName: string,
  deps: FileSystemDep & SerializerDep,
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

  const parsedJournal = parseJournal(content.value);
  if (!parsedJournal) return ok();

  if (parsedJournal.snapshotLine) {
    const deserializeResult = deps.serializer.deserialize<S>(
      parsedJournal.snapshotLine,
    );
    if (!deserializeResult.ok) return deserializeResult;

    stateStore.set(deserializeResult.value);
  }

  const replayResult = replayJournal({
    eventLines: parsedJournal.eventLines,
    commands,
    stateStore,
    deps,
  });
  if (!replayResult.ok) return replayResult;

  return ok();
}

function parseJournal(content: string) {
  const lines = content.split("\n").filter((line) => line.trim() !== "");

  if (lines.length === 0) {
    return null;
  }

  const [snapshotLine, ...eventLines] = lines;

  return { snapshotLine, eventLines };
}

function replayJournal<S>({
  eventLines,
  commands,
  stateStore,
  deps,
}: {
  eventLines: string[];
  commands: CommandFactory<S, unknown>[];
  stateStore: StateStore<S>;
  deps: SerializerDep;
}): Result<void, Error> {
  for (const line of eventLines) {
    if (!line || line.trim() === "") continue;

    const deserializeResult = deps.serializer.deserialize<{
      type: string;
      input: unknown;
      stateHash: string;
      executionTime: Date;
    }>(line);

    if (!deserializeResult.ok) return deserializeResult;

    const { type, input, stateHash, executionTime } = deserializeResult.value;

    const command = commands.find((command) => command._type === type);
    if (!command) {
      throw new Error(`Unknown command type: ${type}`);
    }
    const newState = command(input).dispatch(stateStore.get(), executionTime);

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
    stateStore.set(newState);
  }

  return ok();
}

async function startNewJournal<S>(
  journalFile: string,
  backupFile: string | null,
  journalFileHandleStore: JournalFileHandleStore,
  state: S,
  deps: FileSystemDep & TimeDep & SerializerDep,
): Promise<Result<void, Error>> {
  const journalDir = path.dirname(journalFile);
  const journalDirExists = await deps.fileSystem.access(journalDir);

  if (!journalDirExists.ok) {
    const mkdirResult = await deps.fileSystem.mkdir(journalDir, {
      recursive: true,
    });
    if (!mkdirResult.ok) return mkdirResult;
  }

  const fileHandleResult = await deps.fileSystem.open(journalFile, "a");
  if (!fileHandleResult.ok) return fileHandleResult;

  journalFileHandleStore.set(fileHandleResult.value);

  const appendResult = await appendAndFlushJournalEntry(
    fileHandleResult.value,
    state,
    deps,
  );
  if (!appendResult.ok) return appendResult;

  if (backupFile) {
    const archiveResult = await archiveJournalBackup(backupFile, deps);
    if (!archiveResult.ok) return archiveResult;
  }

  return ok();
}

async function resetJournalFileDescriptor(
  journalFileHandleStore: JournalFileHandleStore,
): Promise<Result<void, Error>> {
  const fileHandle = journalFileHandleStore.get();
  if (fileHandle === null) return ok();

  const closeResult = await fileHandle.close();
  if (!closeResult.ok) return closeResult;

  journalFileHandleStore.set(null);

  return ok();
}

type Options<State> = {
  commands: CommandFactory<State, any>[];
  initialSystem: State;
  journalDirectory: string;
};

type StateStore<State> = SimpleStore<State>;
type JournalFileHandleStore = SimpleStore<FileHandle | null>;

export async function createPrevayler<State>(
  options: Options<State>,
  deps: FileSystemDep & TimeDep & SerializerDep,
): Promise<Prevayler<State>> {
  const state = createSimpleStore<State>(options.initialSystem);
  const journalFileHandle = createSimpleStore<FileHandle | null>(null);

  const journalFilePath = path.join(options.journalDirectory, "journal.log");

  const backupFileNameResult = await createJournalBackup(journalFilePath, deps);

  const isNonNotFoundJournalError =
    !backupFileNameResult.ok &&
    backupFileNameResult.error.type !== "JournalNotFound";
  if (isNonNotFoundJournalError) throw backupFileNameResult.error;

  if (backupFileNameResult.ok) {
    const restoreResult = await restoreJournal(
      options.commands,
      state,
      backupFileNameResult.value,
      deps,
    );
    if (!restoreResult.ok) throw restoreResult.error;
  }

  const startNewResult = await startNewJournal(
    journalFilePath,
    backupFileNameResult.ok ? backupFileNameResult.value : null,
    journalFileHandle,
    state.get(),
    deps,
  );
  if (!startNewResult.ok) throw startNewResult.error;

  return {
    getState: () => state.get(),
    getTimestamp: () => deps.time.now(),
    dispatch: async (command) => {
      return tryAsync(
        async () => {
          const executionTime = new Date(deps.time.now());
          const currentState = state.get();
          const newState = await command.dispatch(currentState, executionTime);

          if (newState === currentState) return;

          const journalFileHandleValue = journalFileHandle.get();
          if (journalFileHandleValue === null) {
            throw Error("Prevayler is closed. Cannot handle event.");
          }

          const stateHash = simpleHash(newState);

          const appendResult = await appendAndFlushJournalEntry(
            journalFileHandleValue,
            {
              type: command.type,
              input: command.input,
              stateHash,
              executionTime,
            },
            deps,
          );

          if (!appendResult.ok) throw appendResult.error;

          state.set(newState);
        },
        (error) => Error(`Failed to dispatch command`, { cause: error }),
      );
    },
    createSnapshot: async () => {
      const journalFileHandleValue = journalFileHandle.get();
      if (journalFileHandleValue === null)
        return err(Error("Journal file not open"));

      const resetResult = await resetJournalFileDescriptor(journalFileHandle);
      if (!resetResult.ok) return resetResult;

      const backupFileNameResult = await createJournalBackup(
        journalFilePath,
        deps,
      );

      if (!backupFileNameResult.ok)
        return err(
          Error(`Failed to create journal backup`, {
            cause: backupFileNameResult.error,
          }),
        );

      const startNewResult = await startNewJournal(
        journalFilePath,
        backupFileNameResult.value,
        journalFileHandle,
        state.get(),
        deps,
      );

      return startNewResult;
    },
    close: async () => {
      const resetResult = await resetJournalFileDescriptor(journalFileHandle);
      return resetResult;
    },
  };
}
