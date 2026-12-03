import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), getCasText: vi.fn(), putCasText: vi.fn(), requireCasObject: vi.fn() }));
vi.mock("../worker/release-db.ts", () => ({ releaseClient: () => ({ connect: async () => {}, end: async () => {}, query: mocks.query }) }));
vi.mock("../worker/oss-upload.ts", () => ({
  getCasText: mocks.getCasText,
  putCasText: mocks.putCasText,
  requireCasObject: mocks.requireCasObject,
  putCasJar: vi.fn(),
}));

import { submitWorkspaceChange, workspaceFile, workspaceSnapshot } from "../worker/release-workspace.ts";

const lobby = { core: { kind: "paper", minecraft_version: "1.21.4", java: "21" }, memory: { initial_mib: 512, maximum_mib: 1024 }, files: [{ source: "Lobby" }], render_files: ["render.yml"] };
const object = (path: string, body = "body") => ({ sha256: "a".repeat(64), size: Buffer.byteLength(body), object_key: `cas/sha256/aa/${path.replaceAll("/", "-")}` });
const revision = {
  id: "10000000-0000-4000-8000-000000000001", version: "1.0.0",
  configs: { "servers/Lobby.json": { name: "Lobby" } },
  objects: { "files/layer/config.yml": object("config.yml"), "files/layer/archive.bin": object("archive.bin") },
};
const env = {} as never;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockResolvedValue({ rows: [revision] });
});

describe("lazy release workspace", () => {
  it("lists metadata without reading OSS and reads exactly the selected editable path", async () => {
    await expect(workspaceSnapshot(env)).resolves.toEqual({
      revision: revision.id, version: "1.0.0",
      files: { "servers/Lobby.json": "{\n  \"name\": \"Lobby\"\n}\n" },
      attachments: {
        "files/layer/config.yml": { size: 4, sha256: "a".repeat(64), editable: true },
        "files/layer/archive.bin": { size: 4, sha256: "a".repeat(64), editable: false },
      },
    });
    expect(mocks.getCasText).not.toHaveBeenCalled();

    mocks.getCasText.mockResolvedValue("body");
    await expect(workspaceFile(env, revision.id, "files/layer/config.yml")).resolves.toEqual({ text: "body" });
    expect(mocks.getCasText).toHaveBeenCalledTimes(1);
    expect(mocks.getCasText).toHaveBeenCalledWith(env, revision.objects["files/layer/config.yml"].object_key, "a".repeat(64), 4);
    await expect(workspaceFile(env, revision.id, "files/layer/archive.bin")).rejects.toMatchObject({ status: 400 });
    expect(mocks.getCasText).toHaveBeenCalledTimes(1);
  });

  it("preserves untouched OSS references and rejects protected paths without GETs", async () => {
    const source = { type: "file", path: "depend/fixture.jar" };
    const configs = {
      "cores.json": { schema_version: 1, artifacts: {
        "paper/1.21.4": { files: [{ target: "paper.jar", source }] },
        "velocity/1.21.4": { files: [{ target: "velocity.jar", source }] },
      } },
      "mods.json": { schema_version: 1, artifacts: {} },
      "plugins.json": { schema_version: 1, artifacts: {} },
      "worlds.json": { schema_version: 1, artifacts: {} },
      "servers/Lobby.json": lobby,
      "servers/Proxy.json": { core: { ...lobby.core, kind: "velocity" }, memory: lobby.memory },
    };
    const protectedMeta = object("secret.txt");
    const oldTemplate = object("render.yml"), spare = object("spare.yml");
    const objects = {
      "depend/fixture.jar": object("fixture.jar"),
      "files/Lobby/render.yml": oldTemplate,
      "files/Lobby/spare.yml": spare,
      "files/private/secret.txt": protectedMeta,
    };
    mocks.query.mockImplementation(async (sql: string) => sql.includes("submit_workspace") ? { rows: [{}] } : { rows: [{ ...revision, configs, objects }] });

    const edited = { ...lobby, memory: { ...lobby.memory, maximum_mib: 2048 } };
    await submitWorkspaceChange(env, { revision: revision.id, title: "edit", changes: { "servers/Lobby.json": JSON.stringify(edited) } }, "MUA:1");
    expect(mocks.getCasText).not.toHaveBeenCalled();
    const submittedObjects = mocks.query.mock.calls.find(([sql]) => String(sql).includes("submit_workspace"))?.[1]?.[2];
    expect(submittedObjects["files/private/secret.txt"]).toBe(protectedMeta);

    await expect(submitWorkspaceChange(env, { revision: revision.id, title: "blocked", changes: { "files/private/secret.txt": "leak" } }, "MUA:1"))
      .rejects.toMatchObject({ status: 400 });
    expect(mocks.getCasText).not.toHaveBeenCalled();

    mocks.getCasText.mockResolvedValue('${NOT_AVAILABLE}');
    await expect(submitWorkspaceChange(env, { revision: revision.id, title: "template", changes: {
      "servers/Lobby.json": JSON.stringify({ ...lobby, render_files: ["render.yml", "spare.yml"] }),
    } }, "MUA:1")).rejects.toMatchObject({ status: 400, message: expect.stringContaining("NOT_AVAILABLE") });
    expect(mocks.getCasText).toHaveBeenCalledExactlyOnceWith(env, spare.object_key, spare.sha256, spare.size);

    mocks.getCasText.mockClear().mockResolvedValue("body");
    await submitWorkspaceChange(env, { revision: revision.id, title: "delete", changes: { "files/Lobby/spare.yml": null } }, "MUA:1");
    const remaining = mocks.query.mock.calls.filter(([sql]) => String(sql).includes("submit_workspace")).at(-1)?.[1]?.[2];
    expect(remaining["files/Lobby/spare.yml"]).toBeUndefined();
    expect(remaining["files/Lobby/render.yml"]).toEqual(oldTemplate);
  });
});
