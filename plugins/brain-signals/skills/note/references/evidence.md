# Evidence behind /note

Each row was checked at its source during the design research (2026-12-23), unless its
status says otherwise. **verified** = read at source; **weak** = abstract, summary or
not re-checked; **myth-rejected** = the claim the design refuses. Sizes are as read; use
them as direction and rough magnitude, not as promises for one reader.

| Principle | Effect as read | Status | Source |
|---|---|---|---|
| Narrative text beats expository text for memory and comprehension | g = .55 [.31, .79] over 37 studies and 78 samples (N = 33,078). Memory g = .72, but with publication bias (Egger p = .02). Comprehension g = .48. Adults g = .44 [.10, .77]. I² = 98%. Read at source. | verified | <https://pmc.ncbi.nlm.nih.gov/articles/PMC8219577/> |
| Signalling: light the relevant part and dim the rest. It still helps expert readers. | Retention g = .53, transfer g = .33 (103 studies, N = 12,201). Cognitive load g = .25. High prior knowledge g = .67 / .55 vs low .42 / .39. The TUM reviewers call this evidence against expertise reversal for signals. Read from the TUM Clearinghouse review of Schneider et al. 2018, not the paywalled original. | verified | <https://www.clearinghouse.edu.tum.de/wp-content/uploads/2018/12/CHU_KR-22_-Schneider_2017_Lernmaterial_Hervorhebungen.pdf> |
| Segmenting (learner-paced steps) and spatial contiguity (words next to the thing they describe) | Segmenting (Rey et al. 2019): transfer d = .35, retention d = .42. Contiguity: Ginns 2006 d = .72 (37 effect sizes); Schroeder & Cenkci 2018 g = .63 (58 effect sizes). Read in the open-access Castro-Alonso et al. 2021 review. | verified | <https://pmc.ncbi.nlm.nih.gov/articles/PMC7940870> |
| Expertise reversal: forced assistance helps novices and hurts experts, so show the whole map first and make steps skippable | Low prior knowledge d = .505 [.26, .75]; high prior knowledge d = -.428 [-.647, -.209]; difference d = .971; I² = 88-91%; N = 5,924. The text says the effect is 'more prevalent in higher education samples'. Read in the full text. | verified | <https://d-nb.info/1398457086/34> |
| Generation: producing an answer beats reading it, so the predict-first prompt counts | d = .40 ('almost half a standard deviation') over 86 studies and 445 effect sizes, with substantial moderator variability. Read in the abstract. | verified | <https://mcdaniel97.github.io/Publications/Bertsch%20et%20al.%202007.pdf> |
| Practice testing and spaced practice do the consolidating; rereading and highlighting do not | Practice testing and distributed practice are rated high utility. Summarization, highlighting, keyword mnemonic, imagery for text and rereading are rated low. This is a utility rating, not a pooled effect size. Checked at abstract level. | verified | <https://pubmed.ncbi.nlm.nih.gov/26173288/> |
| Stable spatial layout (method of loci): positions never move between steps | Overall d = .88 [.47, 1.25]. Young adults d = .42 [.00, .80]. GRADE certainty low to very low, with very strong publication bias. All tasks are lists, so applying this to technical notes is inference. | verified | <https://pmc.ncbi.nlm.nih.gov/articles/PMC12514325/> |
| Context cues are reliable but modest, and work best when few items share a cue: one skin per topic | Mean d = .28 (Smith & Vela 2001), quoted in Smith et al. 2014. Conditions confirmed in the text: few memory targets per cue, and few or poor non-contextual cues at test. The size is secondary to the 2001 paper. | verified | <https://people.tamu.edu/~stevesmith/Smithetal2014.pdf> |
| Bizarre or vivid items win only in a mixed set; in a uniform set the edge disappears | Geraci, McDaniel, Miller & Hughes 2013, Memory & Cognition 41(8): the effect appeared only when bizarre and common items were recalled together. Read from a search abstract only; the PubMed page did not load. No effect size. | weak | <https://pubmed.ncbi.nlm.nih.gov/23737359/> |
| Distinctiveness is relative to a uniform background (the von Restorff isolation effect) | Hunt 1995 is a conceptual review with no pooled effect size. I did not re-check it this run. | weak | <https://link.springer.com/content/pdf/10.3758/bf03197149.pdf> |
| Embellishment drawn around accurate data improves long-term recall | N = 20 (10 per recall arm). At 12-22 days: subject t9 = 2.56 (p = .015), categories t9 = 5.03, trend t9 = 1.95 (p = .042), value message t9 = 2.41 (p = .020). Tests are one-tailed and all charts come from one artist. Read in the PDF. The numbers are confirmed; treat the finding as suggestive. | verified | <https://vis.csail.mit.edu/classes/6.859/readings/pdfs/Bateman-UsefulJunk.pdf> |
| Decoration unrelated to content hurts; pictographs that encode the data do not | Haroz, Kosara & Franconeri, CHI 2015: a superfluous background image hurt memory and reading. Data-encoding pictographs showed no cost. Read from search summaries only; the primary page returned 403. The seductive-details size (Sundararajan & Adesope 2020) is direction only. | weak | <https://tableau.com/sites/default/files/2023-01/Haroz_CHI_2015.pdf> |
| ADHD-trait readers are more distracted by irrelevant visuals, and higher task load removes it | Forster & Lavie 2016, Psychological Science 27(2): ADHD symptom scores predicted interference from irrelevant cartoon distractors, in a nonclinical sample. Read from a search summary. No effect size was verified. | weak | <https://discovery.ucl.ac.uk/id/eprint/1425379/> |
| Working memory holds about 4 chunks, and the ADHD gap tracks working-memory load | Cowan 2001; Alderson 2013 (d = .55 / .49 is secondary); Kofler 2010 (n = 15 vs 14 children). None was re-checked this run. | weak | <https://pubmed.ncbi.nlm.nih.gov/23688211/> |
| Cognitive-accessibility patterns: consistent design, chunking, white space, no unexpected movement | A W3C Working Group Note dated 29 April 2021, not a Recommendation. Patterns 4.2.3, 4.3.5, 4.4.10, 4.5.1, 4.6.1 and 4.6.3 confirmed. Expert consensus, no effect sizes. | verified | <https://www.w3.org/TR/coga-usable/> |
| Typography floor: sans-serif, roman not italic, 1.5 line spacing, no text over patterns | Rello & Baeza-Yates 2013 (48 dyslexic readers) and the BDA 2023 guide (PDF returned 403). Neither was re-checked. Practitioner guidance plus one eye-tracking study. | weak | <https://cdn.bdadyslexia.org.uk/uploads/documents/Advice/style-guide/BDA-Style-Guide-2023.pdf?v=1680514568> |
| Dyslexia fonts (OpenDyslexic, Dyslexie) improve reading: MYTH | g = -0.04 [-0.15, 0.07], p = .5, over 15 studies, 91 effect sizes, N = 688. Read in the PDF abstract. | myth-rejected | <https://strathprints.strath.ac.uk/97732/1/Azzarello-etal-AD-2026-Does-font-improve-reading-in-dyslexic-children-meta-analysis.pdf> |
| Learning-styles matching ('the reader is a visual learner, so give the reader visuals'): MYTH | Virtually no evidence for the required crossover interaction, and several well-designed studies contradict it. There is 'no adequate evidence base' for learning-styles assessment in practice. The reader's stated preference is still a valid design input. Checked at abstract level. | myth-rejected | <https://pubmed.ncbi.nlm.nih.gov/26162104/> |
| Novelty or dopamine proves that varied notes are retained better: MYTH as a proof | Volkow 2011 is correlational PET, and Dodson's model is clinical observation. No performance trial exists. Novelty may help engagement; it is not evidence of retention. | myth-rejected | <https://pubmed.ncbi.nlm.nih.gov/20856250/> |
| A story persuades beyond its evidence, so keep the measured-evidence table next to it | Dahlstrom 2014, PNAS 111 Suppl 4: narratives are 'intrinsically persuasive' and aid comprehension. Read at source. | verified | <https://pmc.ncbi.nlm.nih.gov/articles/PMC4183170/> |
| Interactive articles are under-tested; stepped (slideshow) layouts beat vertical scroll for comprehension | Quote: 'There is limited empirical evaluation of the effectiveness of interactive articles.' Zhi et al.: slideshow comprehension > scroll, desktop only. No pooled effect size. | verified | <https://distill.pub/2020/communicating-with-interactive-articles/> |
| A visual critic helps weak drafts and over-edits strong ones, so it needs a stop rule | Gains concentrate on low-scoring or flawed figures; 'already strong figures are vulnerable to over-editing'. One single-author v1 preprint from 28 Nov 2026. The paper exists and the claim is in it, but it is not peer-reviewed. | weak | <https://arxiv.org/abs/2611.38442> |
| Vision-language models judge visual aesthetics poorly, so taste goes to the reader's vote | GPT-5: mean absolute error .553, correlation .428 with experts. Fine-tuned VisJudge: .421 / .687. 3,090 expert-annotated samples across 32 chart types. Read at source. | verified | <https://arxiv.org/abs/2510.22373> |
| A quiz generated from the source is a cheap completeness gate; good looks do not equal content | GPT-4o posters looked appealing but scored poorly on PaperQuiz. Qwen-2.5 variants won on nearly all metrics with 87% fewer tokens, at about $0.005 per poster. Its readers are models. The arXiv page lists no venue. | verified | <https://arxiv.org/abs/2505.21497> |
| Off-the-shelf design skills give each brief a distinct identity but have no memory across notes | frontend-design asks for 4-6 named hexes and lists default tells to avoid (warm cream with terracotta, near-black with an acid-green accent). It has no rule for varying across generations, and says 'the brief's own words always win'. Read live. | verified | <https://raw.githubusercontent.com/anthropics/skills/main/skills/frontend-design/SKILL.md> |
| NotebookLM has the closest per-output style catalogue, but only for video | 8 named styles plus Auto-select and Custom, limited to users 18+, and unavailable for Cinematic and Short. Generation can take more than 30 minutes. The page says overviews 'may contain inaccuracies'. Read live. | verified | <https://support.google.com/notebooklm/answer/16454555> |
| Story craft: causal chain, curiosity first, comparing two cases, analogy limits, concreteness fading | Trabasso & van den Broek 1985; Kang 2009 (N = 19); Alfieri 2011 (d = .60, conference version); Spiro 1989 (qualitative); Fyfe 2014 (review). None was re-checked this run, so the SME caveats stand. | weak | <https://files.eric.ed.gov/fulltext/ED528947.pdf> |
| A distinct look per NOTE improves recall of that note | No study tests this. It is extrapolated from list-item distinctiveness and the d = .28 context effect. It is a judgement call, tested by the N-of-1 trial in the weakest assumption. | weak | <https://people.tamu.edu/~stevesmith/Smithetal2014.pdf> |

## Myths

The rows marked **myth-rejected** above are the rationales the `quiz` gate fails on a page:
learning-styles matching, dyslexia fonts, and novelty or dopamine offered as proof of retention.

## Rejected alternatives

- **One generalist agent:** it made the two loved pages, but it has no memory across notes, and frontend-design itself has no rule for varying across generations (read live). It grades its own work, and the curse of knowledge (Camerer 1989) hides the gaps a cold reader would catch. Critique must be separate and narrow, because self-critique over-edits strong drafts (Yang 2026, weak).
- **One fixed house template for every note:** the edge from bizarre or vivid items vanishes in a uniform set (Geraci 2013, weak). Context cues weaken when many items share one cue (Smith & Vela, d = .28). Identical box-and-arrow pages lose their picture distinctiveness.
- **A fully random skin with no fixed shell:** the reader would relearn the controls every time, which breaks COGA 4.2.3 (consistent visual design). It also removes the stable baseline that distinctiveness needs.
- **NotebookLM alone:** its styles cover video only. Styles are limited to users 18+, generation can take more than 30 minutes, it makes no skimmable HTML, and it warns of 'inaccuracies'.
- **theme-factory alone:** a fixed pool of 10 presets with no memory of past notes and no claim checks.
- **Napkin, Gamma or tldraw Make Real as the core:** closed and template-bound, with no claim verification. They were not vetted this run.
- **A vision-model 'beauty' score as the taste gate:** it correlates only r = .428 with human experts (VisJudge-Bench).
- **One auditor per SME (memory, ADHD, multimedia, visual, story):** five overlapping critics. Their checks fold into the gates of roles 2, 4, 5 and 6.
- **A new standalone note-atelier plugin (Design A):** brain-signals v1.8.1 already holds the answer-shape rules and the /map, /explain and /diagram family. A second home for those rules would drift.
- **A 'visual learner' personalization mode:** learning-styles matching has no adequate evidence (Pashler 2008).
- **An OpenDyslexic 'dyslexia mode' or disfluent fonts:** dyslexia fonts give g = -0.04 (Azzarello 2026). Disfluent fonts did not help either (Taylor 2020, weak, not re-checked).
- **Autoplay or scrollytelling:** autoplay breaks COGA 4.5.1, slideshow beat vertical scroll (Zhi, via Distill), and forced pacing hurts experts (Tetzlaff 2025).

## Claims dropped during the research

Kept so they are not re-introduced: each failed its source check.

- **Tetzlaff 2025 subgroup claim:** 'in the higher-education subgroup the expert penalty was only d = -0.09, not significant'. The paper's text says the effect is 'more prevalent in higher education samples', and the table could not be parsed. Dropped.
- **Paper2Poster venue:** 'NeurIPS 2025 poster'. The arXiv page lists no venue. Dropped as a credential.
- **Mayer 2023 medians as planning figures:** signalling .70, segmenting .67, contiguity .82, coherence .86, pre-training .78, personalization 1.00. They are own-lab, unweighted and not re-checked. Use the independent pooled figures instead.
- **Seductive details effect sizes:** Rey 2012 d of about .3 / .48 and Sundararajan & Adesope 2020 g of about -.33 come only from secondary sources. Direction kept, size dropped.
- **Alderson 2013:** the working-memory deficit sizes d = .55 / .49 are secondary. Dropped.
- **Bertsch 2007 moderator:** cued recall d of about .55 is secondary. Only the overall d = .40 was confirmed.
- **Zorzi 2012 press figures:** 'doubled accuracy, +20% speed'. A later review found no speed gain. Dropped.
- **Fisher 2014 classroom percentages:** off-task 38.6% vs 28.4%, accuracy 42% vs 55%. These come from a press release about 24 kindergartners. Dropped as evidence for an adult reader.
- **Newton 1990 tapping figures:** about 50% predicted vs 2.5% actual come only from secondary sources. Dropped.
- **Smith & Vela conditions:** 'rich contextual content' and 'interactive encoding' were not in the passage I read. Only 'few targets per cue' and 'few or poor non-contextual cues' were confirmed.
- **PMID 24855019 identity:** never loaded, so I cannot confirm which paper it is. Forster & Lavie 2016 is cited via UCL Discovery instead.
- **Design B's claim that both pages share arrow-key navigation:** only the hub page has it, and neither page has number keys. Corrected; number keys are now a labelled addition.
- **Both designs' implication that caption contiguity, generation prompts and recall cards explain why the pages worked:** neither page has them. Re-labelled as additions.
- **Secondary or excerpt-only figures:** Ginns 2013 personalization (d = .30 / .54), Noetel 2022 per-principle values, Fidyll's '80-90% less markup', and the TheoremExplainAgent figures. Not used.

## Operator additions

**Memory Peg** and **Interview Cut** were added by the operator after the research. No row
above was gathered for them, and none is borrowed:

- Dunlosky et al. 2013 (above) rates the keyword mnemonic and imagery for text **low**
  utility, and the analogy rows are weak. The peg is justified by the reader's own
  experience, not by this table; its gate checks structure only (mapped parts, a break,
  a plain spoken version).
- The Interview Cut follows the verdict-then-3-supports shape of Minto's Pyramid
  Principle. **Unverified here**: cited as the named precedent for the shape, not as
  evidence that it improves recall or interviews.
