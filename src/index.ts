import path from "node:path";
import {
  commandFactoriesToReducerAdapter,
  commandToAction,
  type CommandFactory,
  type Reducer,
} from "./command.ts";
import { simpleHash } from "./utils/simple-hash.ts";
import { type FileHandle, type FileSystemDep } from "./utils/file-system.ts";
import { err, ok, tryAsync, type Result } from "./utils/result.ts";
import type { Prevayler } from "./prevayler.ts";
import type { TimeDep } from "./utils/time.ts";
import { createSimpleStore, type SimpleStore } from "./utils/simple-store.ts";
import type { SerializerDep } from "./utils/serializer.ts";

const createJournalBackup =
  (deps: FileSystemDep) =>
  async (
    journalFilePath: string,
  ): Promise<
    Result<
      string,
      { type: "JournalNotFound" | "BackupNotFound" | "BackupCreationFailed" }
    >
  > => {
    const backup = journalFilePath + ".backup";

    const backupFileExists = await deps.fileSystem.access(backup);
    if (backupFileExists.ok) return ok(backup);

    const journalFileExists = await deps.fileSystem.access(journalFilePath);
    if (!journalFileExists.ok) return err({ type: "JournalNotFound" });

    const renameResult = await deps.fileSystem.rename(journalFilePath, backup);
    if (!renameResult.ok) return err({ type: "BackupCreationFailed" });

    return ok(backup);
  };

const appendAndFlushJournalEntry =
  (deps: SerializerDep) =>
  async <T>(fileHandle: FileHandle, value: T): Promise<Result<void, Error>> => {
    const serializeResult = deps.serializer.serialize(value);
    if (!serializeResult.ok) return serializeResult;

    const line = serializeResult.value + "\n";

    const appendResult = await fileHandle.appendFile(line, {
      encoding: "utf-8",
    });
    if (!appendResult.ok) return appendResult;

    const syncResult = await fileHandle.sync();
    if (!syncResult.ok) return syncResult;

    return ok();
  };

const archiveJournalBackup =
  (deps: FileSystemDep & TimeDep) =>
  async (backup: string): Promise<Result<void, Error>> => {
    const archivedBackup = `${backup}-${deps.time.now()}`;

    const canRename = await deps.fileSystem.rename(backup, archivedBackup);
    if (!canRename.ok) {
      return canRename;
    }

    return ok();
  };

const restoreJournal =
  (deps: FileSystemDep & SerializerDep) =>
  async <S>(
    reducer: Reducer<S, any>,
    stateStore: StateStore<S>,
    journalFileName: string,
  ): Promise<Result<void, Error>> => {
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

    const replayResult = replayJournal(deps)({
      eventLines: parsedJournal.eventLines,
      reducer,
      stateStore,
    });
    if (!replayResult.ok) return replayResult;

    return ok();
  };

function parseJournal(content: string) {
  const lines = content.split("\n").filter((line) => line.trim() !== "");

  if (lines.length === 0) {
    return null;
  }

  const [snapshotLine, ...eventLines] = lines;

  return { snapshotLine, eventLines };
}

const replayJournal =
  (deps: SerializerDep) =>
  <S>({
    eventLines,
    reducer,
    stateStore,
  }: {
    eventLines: string[];
    reducer: Reducer<S, unknown>;
    stateStore: StateStore<S>;
  }): Result<void, Error> => {
    for (const line of eventLines) {
      if (!line || line.trim() === "") continue;

      const deserializeResult = deps.serializer.deserialize<{
        action: unknown;
        stateHash: string;
        executionTime: Date;
      }>(line);

      if (!deserializeResult.ok) return deserializeResult;

      const { action, stateHash, executionTime } = deserializeResult.value;

      const newState = reducer(stateStore.get(), action, executionTime);

      if (simpleHash(newState) !== stateHash) {
        console.warn(
          "Inconsistent state detected after restoring event:\n",
          action,
        );
        throw new Error(
          "Inconsistent state detected during event journal replay. " +
            "https://github.com/klauswuestefeld/prevayler-clj/blob/master/reference.md#inconsistent-state-detected",
        );
      }
      stateStore.set(newState);
    }

    return ok();
  };

const startNewJournal =
  (deps: FileSystemDep & TimeDep & SerializerDep) =>
  async <S>(
    journalFile: string,
    backupFile: string | null,
    journalFileHandleStore: JournalFileHandleStore,
    state: S,
  ): Promise<Result<void, Error>> => {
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

    const appendResult = await appendAndFlushJournalEntry(deps)(
      fileHandleResult.value,
      state,
    );
    if (!appendResult.ok) return appendResult;

    if (backupFile) {
      const archiveResult = await archiveJournalBackup(deps)(backupFile);
      if (!archiveResult.ok) return archiveResult;
    }

    return ok();
  };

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

export const createPrevayler =
  (deps: FileSystemDep & TimeDep & SerializerDep) =>
  async <State>(options: Options<State>): Promise<Prevayler<State>> => {
    const reducer = commandFactoriesToReducerAdapter(options.commands);

    const state = createSimpleStore<State>(options.initialSystem);
    const journalFileHandle = createSimpleStore<FileHandle | null>(null);

    const journalFilePath = path.join(options.journalDirectory, "journal.log");

    const backupFileNameResult =
      await createJournalBackup(deps)(journalFilePath);

    const isNonNotFoundJournalError =
      !backupFileNameResult.ok &&
      backupFileNameResult.error.type !== "JournalNotFound";
    if (isNonNotFoundJournalError) throw backupFileNameResult.error;

    if (backupFileNameResult.ok) {
      const restoreResult = await restoreJournal(deps)(
        reducer,
        state,
        backupFileNameResult.value,
      );
      if (!restoreResult.ok) throw restoreResult.error;
    }

    const startNewResult = await startNewJournal(deps)(
      journalFilePath,
      backupFileNameResult.ok ? backupFileNameResult.value : null,
      journalFileHandle,
      state.get(),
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

            const action = commandToAction(command);
            const newState = reducer(currentState, action, executionTime);

            if (newState === currentState) return;

            const journalFileHandleValue = journalFileHandle.get();
            if (journalFileHandleValue === null) {
              throw Error("Prevayler is closed. Cannot handle event.");
            }

            const stateHash = simpleHash(newState);

            const appendResult = await appendAndFlushJournalEntry(deps)(
              journalFileHandleValue,
              {
                action,
                stateHash,
                executionTime,
              },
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

        const backupFileNameResult =
          await createJournalBackup(deps)(journalFilePath);

        if (!backupFileNameResult.ok)
          return err(
            Error(`Failed to create journal backup`, {
              cause: backupFileNameResult.error,
            }),
          );

        const startNewResult = await startNewJournal(deps)(
          journalFilePath,
          backupFileNameResult.value,
          journalFileHandle,
          state.get(),
        );

        return startNewResult;
      },
      close: async () => {
        const resetResult = await resetJournalFileDescriptor(journalFileHandle);
        return resetResult;
      },
    };
  };
