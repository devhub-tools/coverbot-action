import * as core from "@actions/core"
import axios from "axios"
import { once } from "events"
import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals"
import { postJUnitReports } from "../src/post-junit-reports"

jest.mock("axios", () => ({ __esModule: true, default: { post: jest.fn() } }))

const post = jest.mocked(axios.post)

let folder: string

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "junit-"))
  fs.writeFileSync(path.join(folder, "a.xml"), "<testsuites/>")
  fs.writeFileSync(path.join(folder, "b.xml"), "<testsuites/>")

  const inputs: Record<string, string> = { junit_folder: folder, devhub_api_key: "test-key" }
  jest.spyOn(core, "getInput").mockImplementation(name => inputs[name])
})

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true })
})

test("a failed upload logs its file, is left out of the count, and does not fail the step", async () => {
  const info = jest.spyOn(core, "info").mockImplementation(() => {})
  const error = jest.spyOn(core, "error").mockImplementation(() => {})

  // the stream opens asynchronously, so it is closed before afterEach removes its folder
  post.mockImplementation(async (_url, body) => {
    const stream = (body as { junit_xml: fs.ReadStream }).junit_xml
    stream.destroy()
    await once(stream, "close")
    if (path.basename(String(stream.path)) === "b.xml") throw new Error("Request failed with status code 500")
    return { data: {} } as never
  })

  await expect(postJUnitReports("app.devhub.cloud", "devhub-tools", "devhub", "sha1")).resolves.toBeUndefined()

  expect(post).toHaveBeenCalledTimes(2)
  expect(error).toHaveBeenCalledTimes(1)
  expect(error).toHaveBeenCalledWith("Error uploading file b.xml")
  expect(info).toHaveBeenCalledWith("File a.xml uploaded successfully")
  expect(info).toHaveBeenCalledWith("Uploaded 1 JUnit files")
})
