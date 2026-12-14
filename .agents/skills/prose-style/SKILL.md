---
name: prose-style
description: "Audit companion to text-style.instructions.md (TS1–TS28): pattern-sweep greps with false positives, the machine-sign catalog, worked before/after fixes, and numbered sources. Load when auditing a document about to ship."
---

<!-- vendored from fuzzifikation/agents @ 08c5c38, synced 2026-12-14. Do not edit here: edit upstream and re-run bin/sync -->

# Prose Style: Audit Companion

`text-style.instructions.md` owns the rules (**TS1–TS28**); this skill does not repeat them. Load this file to audit a draft with the machine sweep, check the AI-writing sign catalog, inspect worked fixes, or verify a source.

## 1 The machine pass

These greps list candidates for TS1–TS3, TS13, TS15, TS16, TS18, and TS19. They produce candidates, never verdicts; reading is the audit (TS22).

```sh
# grep 1 (TS1, TS15: restatement and hand-waving)
grep -rniE 'in other words|this means|it can be shown|it is well known|clearly|obvious|trivial|simply' --include='*.md' --include='*.tex' .
# grep 2 (TS3: AI filler vocabulary)
grep -rniE 'delve|showcas|underscor|crucial|vital|notably|additionally|particularly|comprehensive|leverag|facilitat|utiliz|pivotal|seamless|landscape|testament|significantly' --include='*.md' --include='*.tex' .
# grep 3 (TS2: repeated rhetorical caveats)
grep -rniE 'does not establish|not sufficient|not a proof|not certify|does not by itself|alone does not' --include='*.md' --include='*.tex' .
# grep 4 (TS16, TS27: -ing tails and summary padding)
grep -rniE ', (ensuring|highlighting|underscoring|showcasing|demonstrating|indicating|reflecting|enabling|revealing)|not only|in summary|in conclusion|^overall|together, these|it is important' --include='*.md' --include='*.tex' .
# grep 5 (TS18: acting abstractions)
grep -rniE '\b(control|theory|field|discipline|method|approach|framework|literature|objective|definition|problem|analysis|design|chapter|section)\s+(asks|wants|argues|claims|believes|knows|worries|cares|insists|admits|prefers|refuses|decides|settles|forgets|remembers|notes|observes)\b' --include='*.md' --include='*.tex' .
# grep 6 (TS19: bare demonstratives and vague locatives)
grep -rniE '(^|[.;:] )(This|That|These|Those)\s+(is|are|shows|proves|means|follows|fails|gives|makes|leaves|requires|explains|implies)|(^|[.;:] )It\s+(is|does|follows|holds|can|may|gives|needs|makes|costs)|(^|[.;:] )(There|Here)[,\s]' --include='*.md' --include='*.tex' .
# grep 7 (TS13: zombie nouns / nominalisations)
grep -rniE '\b(the|this|that|a|an|its|our|their)\s+([a-z]+(tion|sion|ment|ance|ence|ing))\s+of\b' --include='*.md' --include='*.tex' .
```

Windows: `Select-String -Path *.md,*.tex -Pattern '<same pattern>'`. On grep 3, more than one hit per section breaks TS2; on grep 5, any hit breaks TS18 unless the noun names a person or device; on grep 6, existential "there is/are" and demonstratives followed by a noun are clean, and every other survivor needs a three-word antecedent.

Standing false positives:

* **Predicate adjectives are not passive voice.** Never audit TS13 with an `is/are` + participle grep: in technical prose *is bounded*, *is stable*, *is positive definite* are predicate adjectives, not hidden actors.
* **Necessary qualifiers stay.** "additionally" inside a definition ("asymptotic stability additionally requires convergence") and "not only" excluding a real alternative are load-bearing, not filler.
* **Domain nouns are not zombie nouns.** "the solution of the equation", "a function of x", "the derivative of the bound" name the subject, not a verb in disguise.

## 2 Machine-sign catalog

Drawn from Wikipedia's *Signs of AI writing* (source 6) and the excess-vocabulary study (source 5). Cut or rewrite clusters on sight:

* **Significance puffery:** "stands/serves as a", "is a testament to", "plays a crucial role", "underscores its importance", "evolving landscape" (TS3).
* **Copula avoidance:** "serves as", "stands as", "represents", "constitutes" where "is" works.
* **Vague attribution:** "experts argue", "observers cite", "industry reports", "studies show" without naming the source (TS15).
* **Challenges-and-prospects closers:** "Despite its success, X faces challenges…", "Future Outlook" sections (TS16, TS27).
* **AI-vocabulary clusters:** TS3 words co-occurring in density (source 5).
* **Superficial `-ing` tails:** ", highlighting…", ", ensuring…", ", fostering…", ", encompassing…" (TS16).
* **Decorative negative parallelisms:** "not only X but Y", "it is not just X, it is Y", "X rather than Y" (TS2, TS10).
* **Rule-of-three padding:** three-item adjective or phrase lists where two serve (TS16).
* **Em-dash rhythm:** repeated short-phrase + em-dash + emphatic-ending cadence (TS6).
* **Formatting as fake structure:** bold-for-emphasis everywhere, bold-label bullets, Title Case headings, emoji (TS24).
* **Chat residue and self-narration:** "Certainly!", "I hope this helps", "I preserved your wording" (TS26).

A lone sign proves nothing (perfect grammar, formal register, or one lone word is not evidence). Signs count in clusters; reading stays the audit (TS22).

## 3 Worked fixes

1. "The bound holds only in the linear regime. In other words, outside it the bound says nothing." → Cut the second sentence (TS1).
2. "We omit the argument from signals, but not their time dependence." → "We omit the argument from time-dependent signals." (TS17)
3. "The build fails, in the case where the flag is unset." → "With the flag unset, the build fails." (TS11)
4. "Before adjusting a controller online we ask what we would do with known parameters." → "Before adjusting a controller's parameters online, we design a fixed-parameter controller for a known plant." (TS10)
5. "Robust control asks whether the closed loop is stable. There the unknown parameters still matter." → "In robust control, the engineer checks closed-loop stability. Inside that uncertainty set, the plant parameters still matter." (TS18, TS19)
6. "The rate of convergence is fixed by the pole of the reference model." → "The reference-model pole fixes the convergence rate." (TS13)
7. "The scope, the risks, the costs, and the timeline all live in this document." → "This document states the scope. §2 covers risks, §3 costs, §4 timeline." (TS20)
8. "Except as noted in §3, the upgrade runs automatically when the package is signed and the disk has room." → "The upgrade runs automatically. It needs a signed package and free disk; §3 lists exceptions." (TS17)
9. A 15-line reply whose answer is one sentence → Open with the answer and stop when the reader can act (TS23).
10. A 300-word README ending with "**Key takeaways:**" plus three bolded bullets → Delete the box; short units close with nothing (TS24, TS27).
11. Heading "Free tokens spend wall clock" followed by "On one shared local server, two to four, eight as the ceiling." → Heading "Run at most four local subagents at once." + "On one shared local server, run two to four subagents and never exceed eight." (TS14)

## 4 Sources

1. Gopen & Swan, *The Science of Scientific Writing*, American Scientist 78(6), 1990: topic and stress positions (TS11).
2. Weinberger, Evans & Allesina, *Ten Simple (Empirical) Rules for Writing Science*, PLoS Comp. Biol. 11(4), 2015: short sentences out-cite long ones (TS12).
3. Knuth, Cherry & Guibas, *Mathematical Writing*, 1989: no "clearly/obviously/trivially"; text carries the argument (TS15).
4. Halmos, *How to Write Mathematics*: notation economy (TS9).
5. Kobak et al., *Delving into ChatGPT usage in academic writing through excess vocabulary*, 2024: LLM excess vocabulary (TS3).
6. Wikipedia, *Signs of AI writing* (retrieved 2026-10): machine-sign catalog and false-positive list (TS6, TS16, TS24, TS26).
7. Ausubel (1968), Bransford & Johnson (1972), Mayer (2009): advance organizers and signaling without redundancy (TS27).
8. Weinreich et al., *Not Quite the Average*, ACM TOWeb 2(1), 2008: skim-first structure (TS28).
9. Williams, Bizup & Trimble, *Style: Lessons in Clarity and Grace*, 12th ed., 2019: characters as subjects, actions as verbs, zombie nouns (TS13).
10. Zeiger, *Write Right! Communication Skills for Practicing Engineers*, 2nd ed., 2000: repeat the noun to kill ambiguity (TS19).
11. Google *Developer Documentation Style Guide* (*Pronouns*) & U.S. *Federal Plain Language Guidelines*: demonstratives take nouns, keep subject-verb-object close, topic sentences, main point before exceptions (TS14, TS17, TS19, TS20, TS21).
