# Format evidence — why the nugget looks the way it does

Every rule `scripts/nugget_check.py` enforces, the evidence behind it, and the formats the
design rejected. Sources were re-fetched on **2026-12-22**. A figure that did not verify is
marked **unverified** and carries no weight. All platform figures are **vendor studies**:
proprietary samples with methods the vendors do not fully publish.

## Weakest assumption

**The vendor data predates LinkedIn's 2026 ranking rebuild.** LinkedIn moved feed ranking to
"Generative Recommenders and LLMs" (announced 2026-03-12,
https://news.linkedin.com/2026/ImprovingTheFeed). The paper behind it is "An Industrial-Scale
Sequential Recommender for LinkedIn Feed Ranking", arXiv 2602.12354v3, 2026-09-16, CIKM '26
(https://arxiv.org/html/2602.12354). Each source's window against that 2026-03-12 date:

| Source | Window | Against the rebuild |
|---|---|---|
| AuthoredUp, length | 2025-09 to 2026-02 | Before |
| AuthoredUp, formats (polls) | 2025-03 to 2026-02 | Before |
| MagicPost, links | 2024-07 to 2026-07 | Spans it; the link-card penalty eased over time (−39%, −35%, −27%) |
| Taplio, formats | June 2026 | After |
| Buffer, carousels | Not stated (published 2026-03-19) | Unknown |

**What would settle it:** the operator's own post analytics across several nuggets.

## The approved format

Decided by a five-specialist panel and approved by the operator (2026-12-22).

| Rule | Value | Evidence |
|---|---|---|
| Length | 700–1,000 characters | Panel synthesis: the plain-language editor and the reader persona outweighed the format specialist (see the trade-off below) |
| Hook | ≤ 140 characters | The fold sits at "roughly 140 characters on mobile and 210 on desktop" (Ordinal, 2026-10-28, crediting AuthoredUp; "treat both numbers as approximate"), https://www.tryordinal.com/blog/linkedin-post-character-limit |
| Body | 1-line setup → 3 arrow lines → the trap → THE RULE → the limit → one honest miss | Reader persona (a staff engineer): one claim, three proofs, the failure mode, the rule, the boundary, a cost. W3C COGA 4.4.5 "Keep Text Succinct" |
| Jargon | ≤ 2 technical terms, each said in plain words | W3C COGA Objective 3: 4.4.1 "Use Clear Words", 4.4.2 "Use a Simple Tense and Voice" (Working Group Note, 2021-04-29, https://www.w3.org/TR/coga-usable/). WCAG 2.2 SC 3.1.3 Unusual Words (AAA): a mechanism for definitions "including idioms and jargon"; SC 3.1.4 Abbreviations (AAA) (https://www.w3.org/TR/WCAG22/) |
| No error codes | none in the post | SC 3.1.3 and 3.1.5 Reading Level (AAA): a code is jargon with no plain reading. Codes stay in the Fact Trace |
| Hashtags | 0–3 | Weak and contradictory evidence. ContentIn (updated 2026-11-05): "They no longer boost reach on their own" (https://contentin.io/blog/do-hashtags-work-on-linkedin/). AuthoredUp says 3–5 "can slightly reduce" visibility; ContentIn says 3–5 has "no measured penalty". The sources disagree, so the cap is low and zero is fine |
| Image | at most one sanitized diagram | Taplio, 51,390 posts, June 2026: median impressions "600 for images, 462 for documents and carousels, 460 for video and 307 for text-only" (https://taplio.com/blog/linkedin-post-formats). Sanitized means no repo, path or owner names |
| Link | in the body, crediting the upstream author | MagicPost, 865,980 posts from 15,719 creators, 2024-07 to 2026-07 (2026-10-29): a URL in a text post is "−2%", and a link in the first comment vs the post makes "no measurable difference" (https://magicpost.in/studies/linkedin-link-penalty). Credit costs about 2%; the honesty is worth it |
| No posting tool | the operator posts by hand | The operator's design: a public post is an outward, irreversible step and needs a live human yes. No platform figure is claimed for it |

### The length trade-off, stated openly

- The **format specialist alone recommended 1,300–1,800 characters**.
- AuthoredUp (372,126 posts, 2025-09 to 2026-02, updated 2026-11-05): "Posts between 1,301 and
  2,500 characters generate 27% higher engagement than posts under 400 characters"
  (https://authoredup.com/blog/linkedin-character-limit). That compares against *very* short
  posts, not 700–1,000.
- LigoSocial (134k posts) reportedly shows only +8% for 1,300–1,800 over 600–900 characters for
  the same authors. **Unverified:** the page returned HTTP 403 on 2026-12-22
  (https://ligosocial.com/research/linkedin-post-length).
- The panel chose readability for an ADHD/dyslexic-friendly reader over a possible single-digit
  reach gain. **Rejected:** 1,300–1,800 characters, because the gain is small, partly
  unverified, and it turns a nugget into an essay.

## Rejected formats

| Format | Why rejected | Evidence |
|---|---|---|
| Carousel (PDF document post) | High effort, and the data conflicts | Buffer: "Carousels earned a median engagement rate of 21.77%" on LinkedIn (2026-03-19; LinkedIn post count and metric definition not given, https://buffer.com/resources/data-best-content-format-social-media/). Taplio: documents and carousels have a median of 462 impressions, below images at 600. A rate and a reach figure disagree, and the effort is many times a text post |
| Poll | Reach without engagement | AuthoredUp, 3M+ personal-profile posts, 2025-03 to 2026-02: "Polls return 1.78x reach but only 0.37x engagement, a reach trap, not a growth play" (multipliers relative to each profile's own median; https://authoredup.com/blog/best-performing-content-on-linkedin). An earlier AuthoredUp page says 1.64x reach |
| Link-card-only post | The preview card costs reach | MagicPost, same study: "The link preview alone" −35%, "1,000 impressions become 650"; −39%, −35%, −27% across three periods to 2026-07 (https://magicpost.in/blog/linkedin-external-links-reach, the same study page as above) |
| Essay | Not a nugget | The brag-dossier is already the long form; the post points at one idea. COGA 4.4.5 "Keep Text Succinct" |

Buffer's frequency study (2M+ posts, 94,000+ accounts, 2025-08-28,
https://buffer.com/resources/how-often-to-post-on-linkedin/) does **not** break out formats, so
it is not cited for any format figure above.

## Rejected tools (2026-12-22)

The upstream bundle was read at its pin (`upstream.md`). The other two rows are **per the
design review of 2026-12-22, not re-checked here**.

| Option | Why rejected |
|---|---|
| Adopting sergebulaev/linkedin-skills' whole 12-skill bundle | Its publish path is gated only by a "yes" in chat, and its voice and story memory invites personal detail the FACTS sheet doesn't hold. Its hook, hook-choice and approval patterns are adapted instead (`upstream.md`) |
| claude-blog `blog-repurpose` | Needs a blog post as input, and allows up to 3,000 characters |
| amigoscode `linkedin-poster` | Posts with no human yes |
| Building from scratch | The hook and grounding patterns already exist, MIT-licensed and well used (6,738 stars on 2026-12-22) |
