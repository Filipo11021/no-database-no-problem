import {
  rename,
  access,
  readFile,
  open,
  copyFile,
  mkdir,
} from "node:fs/promises";
import { tryAsync, type Result, ok } from "./result.ts";
import type { PathLike } from "node:fs";
import { memfs } from "memfs";

type ReadFileOptions = {
  encoding: BufferEncoding;
};

type AppendFileOptions = {
  encoding: BufferEncoding;
};

type MkdirOptions = {
  recursive: boolean;
};

export type FileHandle = {
  close: () => Promise<Result<void, Error>>;
  appendFile: (
    data: string,
    options: AppendFileOptions,
  ) => Promise<Result<void, Error>>;
  sync: () => Promise<Result<void, Error>>;
};

type OpenFlags = "a" | "w" | "r" | "r+" | "w+" | "a+";

type FileSystem = {
  rename: (
    oldPath: PathLike,
    newPath: PathLike,
  ) => Promise<Result<void, Error>>;
  access: (path: PathLike) => Promise<Result<void, Error>>;
  readFile: (
    path: PathLike,
    options: ReadFileOptions,
  ) => Promise<Result<string, Error>>;
  open: (
    path: PathLike,
    flags: OpenFlags,
  ) => Promise<Result<FileHandle, Error>>;
  copyFile: (
    source: PathLike,
    destination: PathLike,
  ) => Promise<Result<void, Error>>;
  mkdir: (
    path: PathLike,
    options: MkdirOptions,
  ) => Promise<Result<void, Error>>;
};

export type FileSystemDep = {
  fileSystem: FileSystem;
};

export function createFileSystem(): FileSystem {
  return {
    rename: renameSafely,
    access: accessSafely,
    readFile: readFileSafely,
    open: openSafely,
    copyFile: copyFileSafely,
    mkdir: mkdirSafely,
  };
}

async function mkdirSafely(
  path: PathLike,
  options: MkdirOptions,
): Promise<Result<void, Error>> {
  return tryAsync(
    async () => {
      await mkdir(path, options);
    },
    (error) => Error(`Failed to mkdir ${path.toString()}`, { cause: error }),
  );
}

function copyFileSafely(
  source: PathLike,
  destination: PathLike,
): Promise<Result<void, Error>> {
  return tryAsync(
    async () => {
      await copyFile(source, destination);
    },
    (error) =>
      Error(
        `Failed to copy file ${source.toString()} to ${destination.toString()}`,
        { cause: error },
      ),
  );
}

function openSafely(
  path: PathLike,
  flags: OpenFlags = "a",
): Promise<Result<FileHandle, Error>> {
  return tryAsync(
    async () => {
      const fileHandle = await open(path, flags);
      return {
        close: () =>
          tryAsync(
            async () => await fileHandle.close(),
            (error) =>
              Error(`Failed to close file ${path.toString()}`, {
                cause: error,
              }),
          ),
        appendFile: (data: string, options: AppendFileOptions) =>
          tryAsync(
            async () => await fileHandle.appendFile(data, options),
            (error) =>
              Error(`Failed to append to file ${path.toString()}`, {
                cause: error,
              }),
          ),
        sync: () =>
          tryAsync(
            async () => await fileHandle.sync(),
            (error) =>
              Error(`Failed to sync file ${path.toString()}`, { cause: error }),
          ),
      };
    },
    (error) =>
      Error(`Failed to open file ${path.toString()}`, { cause: error }),
  );
}

function readFileSafely(
  path: PathLike,
  options: ReadFileOptions = { encoding: "utf8" },
): Promise<Result<string, Error>> {
  return tryAsync(
    async () => {
      return await readFile(path, options.encoding);
    },
    (error) =>
      Error(`Failed to read file ${path.toString()}`, { cause: error }),
  );
}

async function renameSafely(
  oldPath: PathLike,
  newPath: PathLike,
): Promise<Result<void, Error>> {
  return tryAsync(
    async () => {
      await rename(oldPath, newPath);
    },
    (error) =>
      Error(`Failed to rename ${oldPath.toString()} to ${newPath.toString()}`, {
        cause: error,
      }),
  );
}

async function accessSafely(path: PathLike): Promise<Result<void, Error>> {
  return tryAsync(
    async () => {
      await access(path);
    },
    (error) => Error(`Failed to access ${path.toString()}`, { cause: error }),
  );
}

export function createInMemoryFileSystem(): FileSystem {
  const nodeInMemoryFileSystem = memfs().fs;

  return {
    rename: async (oldPath, newPath) => {
      return tryAsync(
        async () => {
          nodeInMemoryFileSystem.renameSync(oldPath, newPath);
        },
        (error) =>
          Error(
            `Failed to rename ${oldPath.toString()} to ${newPath.toString()}`,
            { cause: error },
          ),
      );
    },
    access: async (path) => {
      return tryAsync(
        async () => {
          nodeInMemoryFileSystem.accessSync(path);
        },
        (error) =>
          Error(`Failed to access ${path.toString()}`, { cause: error }),
      );
    },
    readFile: async (path, options) => {
      return tryAsync(
        async () => {
          return nodeInMemoryFileSystem
            .readFileSync(path, options.encoding)
            .toString();
        },
        (error) =>
          Error(`Failed to read file ${path.toString()}`, { cause: error }),
      );
    },
    open: async (path, flags) => {
      return tryAsync(
        async () => {
          const fileHandle = nodeInMemoryFileSystem.openSync(path, flags);

          return {
            close: async () => {
              nodeInMemoryFileSystem.closeSync(fileHandle);
              return ok();
            },
            appendFile: async (data: string, options: AppendFileOptions) => {
              nodeInMemoryFileSystem.appendFileSync(path, data, options);
              return ok();
            },
            sync: async () => {
              nodeInMemoryFileSystem.fsyncSync(fileHandle);
              return ok();
            },
          };
        },
        (error) =>
          Error(`Failed to open file ${path.toString()}`, { cause: error }),
      );
    },
    copyFile: async (source, destination) => {
      return tryAsync(
        async () => {
          nodeInMemoryFileSystem.copyFileSync(source, destination);
        },
        (error) =>
          Error(
            `Failed to copy file ${source.toString()} to ${destination.toString()}`,
            {
              cause: error,
            },
          ),
      );
    },
    mkdir: async (path, options) => {
      return tryAsync(
        async () => {
          nodeInMemoryFileSystem.mkdirSync(path, options);
        },
        (error) =>
          Error(`Failed to mkdir ${path.toString()}`, { cause: error }),
      );
    },
  };
}
