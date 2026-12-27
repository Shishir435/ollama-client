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
- **Passage read first**: that passage is the first one in the prompt.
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

## Reranking, after 0.16.1

A 23 MB model (ms-marco-MiniLM-L6) reads the 20 best passages together with the
question and reorders them. 300 questions each, 46 in Hinglish:

| Question about | Passage in the prompt | Passage read first |
| --- | --- | --- |
| A long page | 96.7% → 97.7% (p=0.25) | 76.3% → **83.7%** (p<0.001) |
| A long video | 95.0% → 97.7% (p=0.039) | 69.3% → **80.0%** (p<0.001) |
| An attached file | 94.0% → **97.3%** (p=0.006) | 76.7% → **83.7%** (p=0.002) |
| A long page, in Hinglish | 95.7% → 97.8% (p=1) | 76.1% → 73.9% (p=1) |

Right answers from Gemma 4 E2B, which this did **not** clearly improve:

| Question about | 0.16.1 | With reranking |
| --- | --- | --- |
| A long page (300) | 81.7% | 83.0% (p=0.45) |
| A long video (300) | 72.3% | 74.0% (p=0.47) |
| A long page, in Hinglish (46) | 69.6% | 71.7% (p=1) |

Together 31 questions were gained and 21 lost (p=0.21). An effect this small
needs about 3,000 questions to confirm. These articles leave little room: the
passage was already in 95% of prompts.

On about 600 harder questions about US government pages, outside the extension,
the passage was sent for 87.3% instead of 82.8% on one page, and 57.8% instead
of 51.4% across all files. Finance questions (FiQA) stayed at 76.0%.

- **Speed**: 20 passages take 0.8 s in Chrome 148 and Firefox 162 with two
  workers and 0.45 s with four (Apple M4 Pro). It stops after 2 s and uses the
  scores it has. Playwright's own Firefox build is 14 times slower; do not time
  with it.
- **Languages**: German did not change. Hindi in Devanagari got much worse (right
  passage first on one page: 69% → 42%), so other scripts are left alone.
- **Rejected**: the 16 MB L2 model gained half as much and made FiQA worse.
  Reading 40 passages instead of 20 gained about one point for twice the time.

## What was tried for better search

Measured on 300 real questions about US government pages (MultiDoc2Dial), 165
for contextual retrieval, and on SQuAD and FiQA. "Top 8" is the share of
questions whose passage is among the eight sent to the model.

| Idea | Top 8, one page | Top 8, all files | Decision |
| --- | --- | --- | --- |
| Contextual retrieval, contexts written by Gemma E2B | 86.1% → 86.1% | 70.9% → 72.1% | No: 0.74 s a passage for no clear gain |
| Title and headings added to each passage | within 2 points | within 2 points | No |
| Larger embedding models (arctic, bge, gte) | 82.8% → 82.8–83.5% | 51.4% → 53.1–54.8% | No: twice the time, and everything embedded again |
| Reranker (ms-marco-MiniLM-L6, 23 MB) | 81.2% → 86.0% | 46.8% → 51.6% | Yes, see above |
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
