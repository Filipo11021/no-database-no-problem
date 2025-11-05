import { describe, it } from "node:test";
import {
  addContactCommand,
  createTestPrevayler,
  doNothingCommand,
  throwErrorCommand,
} from "./prepare-test-prevayler.ts";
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

    assert.equal((await prevayler.dispatch(addContactCommand("Ann"))).ok, true);
    assert.equal((await prevayler.dispatch(addContactCommand("Bob"))).ok, true);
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
    const prevayler = await prevaylerFactory({
      commands: [addContactCommand, doNothingCommand],
    });

    await prevayler.dispatch(addContactCommand("Ann"));
    const stateBefore = structuredClone(prevayler.getState());

    assert.equal((await prevayler.dispatch(doNothingCommand(null))).ok, true);
    const stateAfter = prevayler.getState();

    assert.deepStrictEqual(stateAfter, stateBefore);

    assert.equal((await prevayler.close()).ok, true);
  });

  void it("should maintain state consistency and recover correctly after a command fails", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    assert.equal((await prevayler.dispatch(addContactCommand("Ann"))).ok, true);
    assert.equal((await prevayler.dispatch(throwErrorCommand(null))).ok, false);

    assert.deepStrictEqual(prevayler.getState(), {
      contacts: [{ name: "Ann", createdAt: new Date(0) }],
    });

    assert.equal((await prevayler.dispatch(addContactCommand("Bob"))).ok, true);
    assert.equal((await prevayler.close()).ok, true);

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
    assert.equal((await prevayler2.close()).ok, true);
  });

  void it("should only dispatch registered commands", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [] });

    assert.equal(
      (await prevayler.dispatch(addContactCommand("Jan"))).ok,
      false,
    );
    assert.equal((await prevayler.close()).ok, true);
  });

  void it("should throw an error if during replay command type from the journal is not found in the provided commands list", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    assert.equal((await prevayler.dispatch(addContactCommand("Ann"))).ok, true);
    assert.equal((await prevayler.close()).ok, true);

    await assert.rejects(async () => {
      await prevaylerFactory({
        commands: [],
      });
    });
  });

  void it("should restore from snapshot without requiring commands executed before the snapshot", async () => {
    const prevaylerFactory = createTestPrevayler();
    const prevayler = await prevaylerFactory({ commands: [addContactCommand] });

    assert.equal((await prevayler.dispatch(addContactCommand("Ann"))).ok, true);
    assert.equal((await prevayler.createSnapshot()).ok, true);
    assert.equal((await prevayler.close()).ok, true);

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

    assert.equal((await prevayler.close()).ok, true);

    assert.equal(
      (await prevayler.dispatch(addContactCommand("John"))).ok,
      false,
    );
  });
});
