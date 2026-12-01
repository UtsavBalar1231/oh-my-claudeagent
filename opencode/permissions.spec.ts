import type { Plugin } from "@opencode/plugin"
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { operationScope } from "./permissions.ts"

let directory: string | undefined

afterEach(() => {
  if (directory) rmSync(directory, { recursive: true, force: true })
  directory = undefined
})

test("operationScope hands the call's signal to the session read", async () => {
  directory = realpathSync.native(mkdtempSync(join(tmpdir(), "omca-permissions-")))
  mkdirSync(join(directory, ".git"))
  const options: unknown[] = []
  const ctx = {
    session: {
      get: async (_input: unknown, option?: unknown) => {
        options.push(option)
        return { location: { directory } }
      },
    },
    permission: { assert: async () => {} },
  } as unknown as Plugin.Context
  const controller = new AbortController()
  await operationScope(ctx, { sessionID: "ses_one", signal: controller.signal })
  expect(options).toHaveLength(1)
  expect((options[0] as { signal: AbortSignal }).signal).toBe(controller.signal)
})

test("operationScope refuses an aborted call before reading the session", async () => {
  let reads = 0
  const ctx = { session: { get: async () => { reads += 1 } } } as unknown as Plugin.Context
  const controller = new AbortController()
  controller.abort()
  await expect(operationScope(ctx, { sessionID: "ses_one", signal: controller.signal })).rejects.toThrow()
  expect(reads).toBe(0)
})
