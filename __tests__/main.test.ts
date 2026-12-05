import * as core from "@actions/core"
import { beforeEach, expect, jest, test } from "@jest/globals"
import { run } from "../src/main"
import { parse, Result } from "../src/parse"
import { postCoverage } from "../src/post-coverage"
import { postCommitStatus, reportCheckRun } from "../src/report-to-github"

jest.mock("../src/report-to-github")
jest.mock("../src/post-coverage")
jest.mock("../src/parse")
jest.mock("../src/changed-files")
jest.mock("@actions/github", () => ({
  context: {
    eventName: "pull_request",
    repo: { owner: "devhub-tools", repo: "devhub" },
    sha: "merge123",
    ref: "refs/pull/7/merge",
    payload: { pull_request: { head: { sha: "head123" } }, repository: { default_branch: "main" } },
  },
  getOctokit: () => ({}),
}))

const repo = { owner: "devhub-tools", repo: "devhub" }

const inputs: Record<string, string> = {
  github_token: "ghs_token",
  format: "elixir",
  file: "cover/excoveralls.json",
  domain: "app.devhub.cloud",
  subdirectory: "",
  junit_folder: "",
}

const parsed: Result = {
  covered: 80,
  coveredForPatch: 6,
  relevant: 100,
  relevantForPatch: 10,
  percentage: "80.00",
  patchPercentage: "60.00",
  annotations: [
    {
      path: "lib/devhub.ex",
      start_line: 4,
      end_line: 4,
      annotation_level: "warning",
      message: "Line not covered by tests",
    },
  ],
  files: {},
}

const coverageResult = { repository_id: "repo_1", state: "success" as const, message: "80.00% covered" }

let setFailed: jest.SpiedFunction<typeof core.setFailed>

beforeEach(() => {
  jest.spyOn(core, "getInput").mockImplementation(name => inputs[name])
  jest.spyOn(core, "setOutput").mockImplementation(() => {})
  setFailed = jest.spyOn(core, "setFailed").mockImplementation(() => {})
  jest.mocked(parse).mockResolvedValue(parsed)
  jest.mocked(postCoverage).mockResolvedValue({ statusCode: 200, result: coverageResult, headers: {} })
  jest.mocked(postCommitStatus).mockResolvedValue()
  jest.mocked(reportCheckRun).mockResolvedValue()
})

test("posts the commit statuses and the check run with the coverage conclusion", async () => {
  await run()

  expect(postCommitStatus).toHaveBeenCalledWith(expect.anything(), repo, {
    sha: "head123",
    state: "success",
    context: "coverbot",
    description: "80.00% covered",
  })
  expect(reportCheckRun).toHaveBeenCalledWith(expect.anything(), repo, {
    sha: "head123",
    conclusion: "success",
    summary: "Overall: 80.00% covered",
    annotations: parsed.annotations,
  })
  expect(postCommitStatus).toHaveBeenCalledWith(expect.anything(), repo, {
    sha: "head123",
    state: "failure",
    context: "coverbot (patch)",
    description: "6 lines covered out of 10 (60.00%)",
    target_url: "https://app.devhub.cloud/coverbot/coverage/repo_1/head123",
  })
  expect(setFailed).not.toHaveBeenCalled()
})

test("passes when the check run could only warn about its annotations", async () => {
  jest.mocked(reportCheckRun).mockImplementation(async () => {
    core.warning("Could not add annotations to check run 4242: Not Found")
  })
  jest.spyOn(core, "warning").mockImplementation(() => {})

  await run()

  expect(reportCheckRun).toHaveBeenCalledTimes(1)
  expect(postCommitStatus).toHaveBeenCalledTimes(2)
  expect(setFailed).not.toHaveBeenCalled()
})

test("fails the step with GitHub's error when the coverbot commit status is rejected", async () => {
  jest
    .mocked(postCommitStatus)
    .mockRejectedValueOnce(new Error("Could not post the coverbot commit status: Validation Failed"))

  await expect(run()).resolves.toBeUndefined()

  expect(setFailed).toHaveBeenCalledWith("Could not post the coverbot commit status: Validation Failed")
  expect(reportCheckRun).not.toHaveBeenCalled()
})

test("fails the step with GitHub's error when the coverbot (patch) commit status is rejected", async () => {
  jest
    .mocked(postCommitStatus)
    .mockResolvedValueOnce()
    .mockRejectedValueOnce(new Error("Could not post the coverbot (patch) commit status: Not Found"))

  await expect(run()).resolves.toBeUndefined()

  expect(setFailed).toHaveBeenCalledWith("Could not post the coverbot (patch) commit status: Not Found")
})

test("fails the step and posts nothing to GitHub when Devhub rejects the upload", async () => {
  jest.mocked(postCoverage).mockRejectedValue(new Error("Invalid API key"))

  await run()

  expect(setFailed).toHaveBeenCalledWith("Invalid API key")
  expect(postCommitStatus).not.toHaveBeenCalled()
  expect(reportCheckRun).not.toHaveBeenCalled()
})

test("fails the step and posts nothing to GitHub when Devhub returns no result", async () => {
  jest.mocked(postCoverage).mockResolvedValue({ statusCode: 404, result: null, headers: {} })

  await run()

  expect(setFailed).toHaveBeenCalledWith("Failed to report coverage")
  expect(postCommitStatus).not.toHaveBeenCalled()
  expect(reportCheckRun).not.toHaveBeenCalled()
})
