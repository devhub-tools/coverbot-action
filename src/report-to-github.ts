import * as core from "@actions/core"
import { Octokit } from "@octokit/core"
import type { Api } from "@octokit/plugin-rest-endpoint-methods/dist-types/types"
import { Annotation } from "./parse"

export type GitHubClient = Octokit & Api
export type Repo = { owner: string; repo: string }

export type CommitStatus = {
  sha: string
  state: "success" | "failure"
  context: string
  description: string
  target_url?: string
}

export type CheckRunReport = {
  sha: string
  conclusion: "success" | "failure"
  summary: string
  annotations: Annotation[]
}

type GitHubError = { status?: number; response?: { headers?: Record<string, string | undefined> } } | null | undefined

// GitHub takes at most 50 annotations per check run request
const CHUNK_SIZE = 50
const TITLE = "coverbot coverage report"
const NOT_FOUND_RETRIES = 3

export const postCommitStatus = async (octokit: GitHubClient, repo: Repo, status: CommitStatus): Promise<void> => {
  try {
    await octokit.rest.repos.createCommitStatus({ ...repo, ...status })
  } catch (error) {
    throw new Error(`Could not post the ${status.context} commit status: ${describeError(error)}`)
  }
}

// Created already completed, so a failed annotation update can only cost annotations,
// never the conclusion. Updates go one at a time: GitHub appends each one's annotations.
export const reportCheckRun = async (
  octokit: GitHubClient,
  repo: Repo,
  { sha, conclusion, summary, annotations }: CheckRunReport,
  backoff = 1000
): Promise<void> => {
  const [first = [], ...rest] = chunk(annotations)

  const { data: checkRun } = await octokit.rest.checks.create({
    ...repo,
    name: "coverbot",
    head_sha: sha,
    status: "completed",
    conclusion,
    output: { title: TITLE, summary, annotations: first },
  })

  for (const annotationsChunk of rest) {
    try {
      await retryNotFound(
        async () =>
          octokit.rest.checks.update({
            ...repo,
            check_run_id: checkRun.id,
            output: { title: TITLE, summary, annotations: annotationsChunk },
          }),
        backoff
      )
    } catch (error) {
      core.warning(`Could not add annotations to check run ${checkRun.id}: ${describeError(error)}`)
      return
    }
  }
}

// GitHub may answer 404 for a check run it has only just created. That is the likely
// cause of the 404s this retries, not a confirmed one. Anything else may already have
// been applied, and a retry would append its annotations twice.
const retryNotFound = async <T>(
  request: () => Promise<T>,
  backoff: number,
  retries = NOT_FOUND_RETRIES
): Promise<T> => {
  try {
    return await request()
  } catch (error) {
    if (retries === 0 || (error as GitHubError)?.status !== 404) throw error
    await new Promise(resolve => setTimeout(resolve, backoff))
    return retryNotFound(request, backoff * 2, retries - 1)
  }
}

const chunk = (annotations: Annotation[]): Annotation[][] =>
  Array.from({ length: Math.ceil(annotations.length / CHUNK_SIZE) }, (_, i) =>
    annotations.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)
  )

const describeError = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error)
  const requestId = (error as GitHubError)?.response?.headers?.["x-github-request-id"]
  return requestId ? `${message} (GitHub request id ${requestId})` : message
}
