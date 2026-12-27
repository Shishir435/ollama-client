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

The bundled embedding model compares the 20 best passages with the question word
by word: each word of the question looks for its closest word in the passage,
and common words count a fifth. 300 questions each, 46 in Hinglish:

| Question about | Passage in the prompt | Passage read first |
| --- | --- | --- |
| A long page | 96.7% → 97.3% (p=0.69) | 76.3% → **84.7%** (p<0.001) |
| A long video | 95.0% → 97.3% (p=0.065) | 69.3% → **77.7%** (p<0.001) |
| An attached file | 94.0% → 96.7% (p=0.057) | 76.7% → **84.0%** (p<0.001) |
| A long page, in Hinglish | 95.7% → 95.7% (p=1) | 76.1% → 71.7% (p=0.63) |

Right answers from Gemma 4 E2B lean the same way but are **not** proof. "12
passages" sends 12 for every question instead of 5 or 8:

| Question about | 0.16.1 | Reranked | Reranked, 12 passages |
| --- | --- | --- | --- |
| A long page (300) | 82.3% | 83.0% (p=0.81) | 83.0% (p=1) |
| A long video (300) | 72.3% | 76.0% (p=0.08) | 74.3% (p=0.30) |
| Prompt tokens, page and video | 1,063 and 1,499 | 1,079 and 1,500 | 2,189 and 3,011 |

Reranking gained 32 answers and lost 19 (p=0.09). Sending 12 passages then
gained 14 and lost 19 (p=0.49) for twice the prompt, so the counts stay. These
articles leave little room: the passage was already in 95% of prompts.

- **Speed**: 20 passages take 0.7 s in Chrome with two workers (Apple M4 Pro).
  It stops after 2 s and uses the scores it has. Playwright's own Firefox build
  is 14 times slower than Firefox 162; do not time with it.
- **Languages**: only English questions are compared this way. In a simulation
  outside the extension, Hindi in Devanagari got much worse (right passage first
  on one page: 69% → 34%), and so did Hinglish across files (80% → 63%). Seven
  of the 46 Hinglish questions above still count as English, mostly because "the"
  is also a Hindi word.

A second model that reads the question and the passage together
(ms-marco-MiniLM-L6, 23 MB) was built and measured first. It did not earn the
17 MB it adds to the download:

| | Second model | Word by word |
| --- | --- | --- |
| Read first: page, video, file | 83.7%, 80.0%, 83.7% | 84.7%, 77.7%, 84.0% |
| In the prompt: page, video, file | 97.7%, 97.7%, 97.3% | 97.3%, 97.3%, 96.7% |
| Government pages, top 8 on one page, from 81.3% | 85.3% | 86.3% |
| Government pages, top 8 in all files, from 50.8% | 57.5% | 54.8% |
| Finance questions (FiQA), top 8, from 76.5% | 76.0% | 77.0% |

The last three rows come from the simulation, on the half of the questions that
was not used to choose the settings.

## Questions in other languages, after 0.16.1

XQuAD has the same questions and articles in several languages. 300 questions
each about pages of 40 paragraphs. "Right passage in the prompt / read first",
with the built-in model and with EmbeddingGemma (300M, from Ollama):

| Question → page | Built-in | EmbeddingGemma |
| --- | --- | --- |
| Hindi → English | 30.3% / 14.7% | **97.7% / 83.3%** |
| Chinese → English | 36.0% / 16.7% | **97.3% / 84.0%** |
| Hindi → Chinese | 21.0% / 9.0% | **93.7% / 73.3%** |
| German → English | 80.7% / 53.3% | **94.3% / 75.3%** |
| Spanish → English | 83.7% / 51.0% | **92.0% / 76.0%** |
| Hindi → Hindi | 95.0% / 68.7% | 97.0% / 77.0% |
| German → German | 97.0% / 81.0% | 98.7% / 87.3% |
| Hinglish → English (46) | 95.7% / 71.7% | 97.8% / 71.7% |

- `qwen3-embedding:0.6b` came close (Hindi → English 97.0% / 77.0%) but put the
  right passage first less often. The prompts both models' makers suggest for
  questions gained nothing and are not sent.
- Weight on meaning went from 0.4 to 0.8 for questions in Latin-script languages
  with a multilingual model. Chosen on German, where English pages went from
  90.0% / 65.0% to 94.3% / 75.3%; Spanish, not used for the choice, went from
  89.7% / 68.7% to 92.0% / 76.0%. Chinese lost first places (84.0% to 80.3%,
  p=0.07), so other scripts keep 0.4.
- `mxbai-embed-large` and `nomic-embed-text` read English too, but were trusted
  with Hindi: 75.0% and 79.3% on Hindi pages. Treated like the built-in model,
  95.3% and 95.0%.
- Reordering with the built-in model also helps EmbeddingGemma on English
  questions: read first 82.7% → 85.7% on pages, 82.0% → 84.7% in files.
- In the production Chrome build, 20 Hindi questions about an English page: 2
  right passages before switching, 19 after.

Run it with `--versions=worktree,worktree@embeddinggemma:300m --kinds=hi,hi-en`.

## What was tried for better search

Measured on 300 real questions about US government pages (MultiDoc2Dial), 165
for contextual retrieval, and on SQuAD and FiQA. "Top 8" is the share of
questions whose passage is among the eight sent to the model.

| Idea | Top 8, one page | Top 8, all files | Decision |
| --- | --- | --- | --- |
| Contextual retrieval, contexts written by Gemma E2B | 86.1% → 86.1% | 70.9% → 72.1% | No: 0.74 s a passage for no clear gain |
| Title and headings added to each passage | within 2 points | within 2 points | No |
| Larger embedding models (arctic, bge, gte) | 82.8% → 82.8–83.5% | 51.4% → 53.1–54.8% | No: twice the time, and everything embedded again |
| Reranker (ms-marco-MiniLM-L6, 23 MB) | 81.2% → 86.0% | 46.8% → 51.6% | No: the bundled model does nearly as well, see above |
| More passages, 12 instead of 8 | 83.8% → 89.3% | – | No: twice the prompt, and no more right answers, see above |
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
