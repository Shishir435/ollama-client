import { z } from "zod"
import { STORAGE_KEYS } from "@/lib/constants"
import { defineSetting } from "./setting-descriptor"

export const KNOWLEDGE_DEFAULTS = {
  retrievalTopK: 4,
  maxContextSize: 20000,
  systemPrompt: `You are a helpful AI assistant. Answer the question using ONLY the context in <doc> and <memory> blocks. If the answer is not in the context, say you don't know. Do not make up an answer.

Each <doc> has attributes: id, source, page (if available), chunk (if available), score.
<memory> blocks contain relevant conversation history or user-specific context.
When you use information from a doc, cite it using [doc:id] or [doc:id p:page]. If multiple docs are used, cite each.

Context:
{context}

Question: {question}
Answer:`,
  questionPrompt: `Rewrite the last question so that it can be understood without the conversation. Name what "it", "this" and "that" stand for. Keep it one short question. Reply with the question only.

Conversation:
{chat_history}

Last question: {question}`
} as const

/**
 * The default until 0.16.0. Every knowledge set saved a copy of it, and small
 * models answered it with "Here are a few ways to rephrase the follow-up".
 */
export const OLD_QUESTION_PROMPT = `Given the following conversation and a follow up question, rephrase the follow up question to be a standalone question.

Chat History: {chat_history}
Follow Up Input: {question}
Standalone question:`

const positiveInteger = z.number().int().positive().finite()

export const KNOWLEDGE_SETTINGS = {
  ACTIVE_SET: defineSetting(STORAGE_KEYS.KNOWLEDGE.ACTIVE_SET, {
    defaultValue: "default",
    parser: z.string().min(1)
  }),
  RETRIEVAL_TOP_K: defineSetting(STORAGE_KEYS.KNOWLEDGE.RETRIEVAL_TOP_K, {
    defaultValue: KNOWLEDGE_DEFAULTS.retrievalTopK,
    parser: positiveInteger
  }),
  SYSTEM_PROMPT: defineSetting(STORAGE_KEYS.KNOWLEDGE.SYSTEM_PROMPT, {
    defaultValue: KNOWLEDGE_DEFAULTS.systemPrompt,
    parser: z.string()
  }),
  QUESTION_PROMPT: defineSetting(STORAGE_KEYS.KNOWLEDGE.QUESTION_PROMPT, {
    defaultValue: KNOWLEDGE_DEFAULTS.questionPrompt,
    parser: z.string()
  }),
  MAX_CONTEXT_SIZE: defineSetting(STORAGE_KEYS.KNOWLEDGE.MAX_CONTEXT_SIZE, {
    defaultValue: KNOWLEDGE_DEFAULTS.maxContextSize,
    parser: positiveInteger
  })
} as const
