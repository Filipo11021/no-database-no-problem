import { describe, it } from "node:test";
import {
  addContactCommand,
  createTestPrevayler,
  doNothingCommand,
  throwErrorCommand,
} from "./prepare-test-prevayler.js";
import assert from "node:assert/strict";

void describe("Prevayler", () => {
  void it("should start with the initial state on its first run", async () => {
    const initialState = { contacts: [] };

    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({
      commands: [],
      initialState,
    });

    assert.deepStrictEqual(prevayler.getState(), initialState);
    await prevayler.close();
  });

  void it("should recover the last state from the journal after a restart", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    await prevayler.dispatch(addContactCommand("Ann"));
    await prevayler.dispatch(addContactCommand("Bob"));
    await prevayler.close();

    const prevayler2 = await prevaylerFactory({
      commands: [addContactCommand],
    });

    assert.deepStrictEqual(prevayler2.getState(), {
      contacts: [
        { name: "Ann", createdAt: new Date(0) },
        { name: "Bob", createdAt: new Date(1) },
      ],
    });
    await prevayler2.close();
  });

  void it("should not change state if command does nothing", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    await prevayler.dispatch(addContactCommand("Ann"));
    const stateBefore = structuredClone(prevayler.getState());

    await prevayler.dispatch(doNothingCommand(null));
    const stateAfter = prevayler.getState();

    assert.deepStrictEqual(stateAfter, stateBefore);

    await prevayler.close();
  });

  void it("should maintain state consistency and recover correctly after a command fails", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    await prevayler.dispatch(addContactCommand("Ann"));
    await assert.rejects(prevayler.dispatch(throwErrorCommand(null)));

    assert.deepStrictEqual(prevayler.getState(), {
      contacts: [{ name: "Ann", createdAt: new Date(0) }],
    });
    await prevayler.dispatch(addContactCommand("Bob"));
    await prevayler.close();

    const prevayler2 = await prevaylerFactory({
      commands: [addContactCommand],
    });
    assert.deepStrictEqual(prevayler2.getState(), {
      contacts: [
        { name: "Ann", createdAt: new Date(0) },
        // time is used to create archive file
        { name: "Bob", createdAt: new Date(2) },
      ],
    });
    await prevayler2.close();
  });

  void it("should throw an error if a command type from the journal is not found in the provided commands", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    await prevayler.dispatch(addContactCommand("Ann"));
    await prevayler.close();

    await assert.rejects(async () => {
      await prevaylerFactory({
        commands: [],
      });
    });
  });

  void it("should restore from snapshot without requiring commands executed before the snapshot", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    await prevayler.dispatch(addContactCommand("Ann"));
    await prevayler.createSnapshot();
    await prevayler.close();

    await prevaylerFactory({
      commands: [],
    });

    assert.deepStrictEqual(prevayler.getState(), {
      contacts: [{ name: "Ann", createdAt: new Date(0) }],
    });
  });

  void it("should throw an error if execute command after closing", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });
    await prevayler.close();

    await assert.rejects(prevayler.dispatch(addContactCommand("John")));
  });
});
