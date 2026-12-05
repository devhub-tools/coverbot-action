import * as core from "@actions/core"
import { RequestError } from "@octokit/request-error"
import { beforeEach, describe, expect, jest, test } from "@jest/globals"
import { Annotation } from "../src/parse"
import { GitHubClient, postCommitStatus, reportCheckRun } from "../src/report-to-github"

const repo = { owner: "devhub-tools", repo: "devhub" }
const checkRunId = 4242
const requestId = "C0DE:1234:5678"

const annotations = (count: number): Annotation[] =>
  Array.from({ length: count }, (_, i) => ({
    path: "lib/devhub.ex",
    start_line: i + 1,
    end_line: i + 1,
    annotation_level: "warning",
    message: "Line not covered by tests",
  }))

const gitHubError = (status: number, message: string): RequestError =>
  new RequestError(message, status, {
    request: { method: "PATCH", url: `https://api.github.com/check-runs/${checkRunId}`, headers: {} },
    response: {
      status,
      url: `https://api.github.com/check-runs/${checkRunId}`,
      headers: { "x-github-request-id": requestId },
      data: {},
    },
  })

const stubOctokit = () => {
  const create = jest.fn(async (_request: object) => ({ data: { id: checkRunId } }))
  const update = jest.fn(async (_request: object) => ({ data: { id: checkRunId } }))
  const createCommitStatus = jest.fn(async (_request: object) => ({ data: {} }))
  const octokit = { rest: { checks: { create, update }, repos: { createCommitStatus } } } as unknown as GitHubClient
  return { octokit, create, update, createCommitStatus }
}

const report = (count: number) => ({
  sha: "abc123",
  conclusion: "success" as const,
  summary: "Overall: 91.20% covered",
  annotations: annotations(count),
})

let warning: jest.SpiedFunction<typeof core.warning>

beforeEach(() => {
  warning = jest.spyOn(core, "warning").mockImplementation(() => {})
})

describe("reportCheckRun", () => {
  test("creates the check run completed with every annotation when there are 50 or fewer", async () => {
    const { octokit, create, update } = stubOctokit()

    await reportCheckRun(octokit, repo, report(30), 0)

    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({
      ...repo,
      name: "coverbot",
      head_sha: "abc123",
      status: "completed",
      conclusion: "success",
      output: { title: "coverbot coverage report", summary: "Overall: 91.20% covered", annotations: annotations(30) },
    })
    expect(update).not.toHaveBeenCalled()
  })

  test("creates the check run with no annotations when only the patch has relevant lines", async () => {
    const { octokit, create, update } = stubOctokit()

    await reportCheckRun(octokit, repo, { ...report(0), conclusion: "failure" }, 0)

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "completed",
        conclusion: "failure",
        output: expect.objectContaining({ annotations: [] }),
      })
    )
    expect(update).not.toHaveBeenCalled()
  })

  test("sends the annotations past the first 50 one update at a time", async () => {
    const { octokit, create, update } = stubOctokit()
    let releaseFirst: () => void = () => {}
    update.mockImplementationOnce(
      async () =>
        new Promise(resolve => {
          releaseFirst = () => resolve({ data: { id: checkRunId } })
        })
    )

    const reporting = reportCheckRun(octokit, repo, report(120), 0)
    await new Promise(resolve => setImmediate(resolve))

    expect(update).toHaveBeenCalledTimes(1)

    releaseFirst()
    await reporting

    const all = annotations(120)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        conclusion: "success",
        output: expect.objectContaining({ annotations: all.slice(0, 50) }),
      })
    )
    expect(update.mock.calls).toEqual([
      [
        {
          ...repo,
          check_run_id: checkRunId,
          output: {
            title: "coverbot coverage report",
            summary: "Overall: 91.20% covered",
            annotations: all.slice(50, 100),
          },
        },
      ],
      [
        {
          ...repo,
          check_run_id: checkRunId,
          output: {
            title: "coverbot coverage report",
            summary: "Overall: 91.20% covered",
            annotations: all.slice(100),
          },
        },
      ],
    ])
    expect(warning).not.toHaveBeenCalled()
  })

  test("retries an annotation update GitHub answers with 404 until it succeeds", async () => {
    const { octokit, update } = stubOctokit()
    update.mockRejectedValueOnce(gitHubError(404, "Not Found")).mockRejectedValueOnce(gitHubError(404, "Not Found"))

    await reportCheckRun(octokit, repo, report(60), 0)

    expect(update).toHaveBeenCalledTimes(3)
    expect(warning).not.toHaveBeenCalled()
  })

  test("warns with the check run and request id once the 404 retries run out, and sends no more chunks", async () => {
    const { octokit, update } = stubOctokit()
    update.mockRejectedValue(gitHubError(404, "Not Found"))

    await reportCheckRun(octokit, repo, report(120), 0)

    const secondChunk = [
      expect.objectContaining({ output: expect.objectContaining({ annotations: annotations(120).slice(50, 100) }) }),
    ]
    expect(update.mock.calls).toEqual([secondChunk, secondChunk, secondChunk, secondChunk])
    expect(warning).toHaveBeenCalledTimes(1)
    expect(warning).toHaveBeenCalledWith(
      `Could not add annotations to check run ${checkRunId}: Not Found (GitHub request id ${requestId})`
    )
  })

  test("warns without retrying when GitHub rejects an annotation update with anything but 404", async () => {
    const { octokit, update } = stubOctokit()
    update.mockRejectedValue(gitHubError(422, "Validation Failed"))

    await reportCheckRun(octokit, repo, report(120), 0)

    expect(update).toHaveBeenCalledTimes(1)
    expect(warning).toHaveBeenCalledTimes(1)
    expect(warning).toHaveBeenCalledWith(
      `Could not add annotations to check run ${checkRunId}: Validation Failed (GitHub request id ${requestId})`
    )
  })

  test("rejects when GitHub refuses to create the check run", async () => {
    const { octokit, create, update } = stubOctokit()
    create.mockRejectedValue(gitHubError(403, "Resource not accessible by integration"))

    await expect(reportCheckRun(octokit, repo, report(120), 0)).rejects.toThrow(
      "Resource not accessible by integration"
    )
    expect(update).not.toHaveBeenCalled()
  })
})

describe("postCommitStatus", () => {
  test("posts the commit status", async () => {
    const { octokit, createCommitStatus } = stubOctokit()
    const status = {
      sha: "abc123",
      state: "success" as const,
      context: "coverbot (app)",
      description: "91.20% covered",
    }

    await postCommitStatus(octokit, repo, status)

    expect(createCommitStatus).toHaveBeenCalledWith({ ...repo, ...status })
  })

  test("names the status and GitHub's error when GitHub rejects it", async () => {
    const { octokit, createCommitStatus } = stubOctokit()
    createCommitStatus.mockRejectedValue(gitHubError(422, "No commit found for SHA: abc123"))

    await expect(
      postCommitStatus(octokit, repo, {
        sha: "abc123",
        state: "failure",
        context: "coverbot (patch)",
        description: "3 lines covered out of 10 (30.00%)",
      })
    ).rejects.toThrow(
      `Could not post the coverbot (patch) commit status: No commit found for SHA: abc123 (GitHub request id ${requestId})`
    )
  })

  test("names the status when the error carries no request id", async () => {
    const { octokit, createCommitStatus } = stubOctokit()
    createCommitStatus.mockRejectedValue(new Error("getaddrinfo ENOTFOUND api.github.com"))

    await expect(
      postCommitStatus(octokit, repo, { sha: "abc123", state: "success", context: "coverbot", description: "91.20%" })
    ).rejects.toThrow("Could not post the coverbot commit status: getaddrinfo ENOTFOUND api.github.com")
  })
})
