import { ChangedFiles } from "./changed-files"
import { parse as parseElixir } from "./parse/elixir"
import { parse as parseGo } from "./parse/go"
import { parse as parseLcov } from "./parse/lcov"
import { parse as parseRuby } from "./parse/ruby"

export type ParseResult = {
  covered: number
  coveredForPatch: number
  relevant: number
  relevantForPatch: number
  annotations: Annotation[]
  files: Record<string, Record<number, boolean>>
}

export type Annotation = {
  path: string
  start_line: number
  end_line: number
  start_column?: number
  end_column?: number
  annotation_level: "notice" | "warning" | "failure"
  message: string
  title?: string
  raw_details?: string
}

export type Result = ParseResult & {
  percentage: string
  patchPercentage: string
}

export type Parse = (file: string, changedFiles: ChangedFiles, subdirectory: string) => Promise<Result | void>

export const parse = async (
  format: string,
  file: string,
  changedFiles: ChangedFiles,
  subdirectory: string
): Promise<Result> => {
  let parseFunction: Parse

  switch (format) {
    case "elixir":
      parseFunction = parseElixir
      break
    case "ruby":
      parseFunction = parseRuby
      break
    case "go":
      parseFunction = parseGo
      break
    case "lcov":
      parseFunction = parseLcov
      break
    default:
      throw new Error(`Unsupported format: ${format}`)
  }

  // lcov returns nothing once it has failed the step itself
  return (await parseFunction(file, changedFiles, subdirectory)) as Result
}
