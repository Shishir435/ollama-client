# Does a new version answer better?

`pnpm benchmark:answers` asks several versions of the extension the same
questions and compares what each one finds.

```sh
pnpm benchmark:answers                                        # a few minutes, no model
pnpm benchmark:answers --versions=0.15.5,0.16.0,worktree      # any tag or commit
pnpm benchmark:answers --kinds=page,video --questions=100
pnpm benchmark:answers --model=gemma4:e2b-mlx                 # also answers and summaries
```

The report is written to `.cache/answer-quality/report.md`.

## Method

- Each version's own `src` and `packages` are unpacked from Git, and the
  question goes through that version's `buildRagContext` at default settings
  with the bundled embedding model.
- Questions are SQuAD 1.1 dev (CC BY-SA 4.0, checksum pinned): real people's
  questions about 48 Wikipedia articles. An article is given as a page, as a
  video's automatic captions (no capitals or punctuation), or as an attached
  file. 46 of the questions were also written in Hinglish.
- **Passage in the prompt**: the answer and the words around it reach the model.
- **Right answer**: the model's reply names one of the accepted answers.
- **Summary coverage**: a page is cut into ten parts. A part counts when the
  summary names something people asked about that is said only in that part.
- Ranges are 95% Wilson intervals. `p` is an exact McNemar test on the same
  questions: under 0.05, the change is unlikely to be luck.

## Results, December 27, 2026

Without a model, 300 questions each (46 in Hinglish). Passage in the prompt:

| Question about | 0.15.5 | 0.16.0 | 0.16.1 |
| --- | --- | --- | --- |
| A long page | 81.3% | 96.7% (p<0.001) | 96.7% |
| A long video | 36.7% | 95.3% (p<0.001) | 95.0% |
| An attached file | 77.7% | 94.0% (p<0.001) | 94.0% |
| A long page, in Hinglish | 69.6% | 95.7% (p=0.002) | 95.7% |

With Gemma 4 E2B (`gemma4:e2b-mlx`), a 16K window, 100 questions (46 in
Hinglish) and the 20 longest articles:

| Measure | 0.15.5 | 0.16.0 | 0.16.1 |
| --- | --- | --- | --- |
| Summary coverage | 28.5% | 35.0% (p=0.047) | **54.0%** (p<0.001) |
| Right answer, long page | 69.0% | 82.0% (p=0.015) | 82.0% |
| Right answer, Hinglish | 50.0% | 71.7% (p=0.031) | 71.7% |

Each `p` compares with the version to its left. 0.16.0 made search better, and
0.16.1 makes long summaries better: 15 of the 20 articles are covered better
than in 0.16.0, 2 worse and 3 the same (sign test, p=0.002). Its summaries are
also about a third longer, which explains part of the gain.

## What was tried for better search

Measured on 300 real questions about US government pages (MultiDoc2Dial), 165
for contextual retrieval, and on SQuAD and FiQA. "Top 8" is the share of
questions whose passage is among the eight sent to the model.

| Idea | Top 8, one page | Top 8, all files | Decision |
| --- | --- | --- | --- |
| Contextual retrieval, contexts written by Gemma E2B | 86.1% → 86.1% | 70.9% → 72.1% | No: 0.74 s a passage for no clear gain |
| Title and headings added to each passage | within 2 points | within 2 points | No |
| Larger embedding models (arctic, bge, gte) | 82.8% → 82.8–83.5% | 51.4% → 53.1–54.8% | No: twice the time, and everything embedded again |
| Reranker (ms-marco-MiniLM-L6, 23 MB) | 81.2% → 86.0% | 46.8% → 51.6% | Best next step; no gain on FiQA, and its speed in the browser is unknown |
| Hinglish questions translated first | – | – | No: the passage was already in the top 8 for all 46 |

## Follow-up questions

A question such as "and how long does it take?" is rewritten by the chat model
before a workspace or knowledge set is searched. With Gemma E2B:

| Searched for | Top 8, one page | Top 8, all files |
| --- | --- | --- |
| The question as typed | 82.7% | 49.0% |
| The rewrite, 0.16.0 | 24.3% | 9.7% |
| The rewrite and the question, 0.16.1 | 84.7% | 55.3% |

In 0.16.0, most rewrites were the model's "Here are a few ways to rephrase…".

## Limits

- Wikipedia articles are tidier than most pages, and captions made from text
  are tidier than speech.
- The Hinglish questions are few, were written for this test, and keep names
  and English words, which makes them easier to match.
- Parts of one article are not independent, so the table's `p` for summaries is
  somewhat too small. The count by article above does not have that problem.
- Models vary. Results for one small model say little about others.
