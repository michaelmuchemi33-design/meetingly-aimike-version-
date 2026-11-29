import { describe, expect, it } from "vitest"
import { buildPracticeQuestionPrompt, buildPracticeReviewPrompt } from "../src/lib/interview-practice"

describe("interview practice prompts", () => {
  it("asks one role-grounded question and withholds the sample answer", () => {
    const prompt = buildPracticeQuestionPrompt("technical")
    expect(prompt).toContain("technical question")
    expect(prompt).toContain("saved interview brief")
    expect(prompt).toContain("Ask one realistic")
    expect(prompt).toContain("Do not give me the answer")
  })

  it("asks for a different question after the previous one", () => {
    const prompt = buildPracticeQuestionPrompt("mixed", "Tell me about yourself")
    expect(prompt).toContain("Tell me about yourself")
    expect(prompt).toContain("Choose a different competency or angle")
  })

  it("scores the candidate's answer and insists on factual grounding", () => {
    const prompt = buildPracticeReviewPrompt("How would you secure an API?", "I would use authentication and rate limits.")
    expect(prompt).toContain("How would you secure an API?")
    expect(prompt).toContain("authentication and rate limits")
    expect(prompt).toContain("Scorecard")
    expect(prompt).toContain("never invent employers")
    expect(prompt).toContain("Likely follow-up")
  })
})
