---
name: text-style
description: "Prose law for all text a human reads, AI replies and reasoning included: the eight invariants and TS1–TS28. Point before detail, actors as subjects, short subjects with early verbs, instructions stated as actions, cut filler, one name per thing, references that resolve, structure follows length. Not for code. Audit greps, machine-sign catalog, worked fixes, and sources load from the prose-style skill."
applyTo: "**/*.md,**/*.tex,**/*.rst,**/*.txt"
---

<!-- vendored from fuzzifikation/agents @ 08c5c38, synced 2026-12-14. Do not edit here: edit upstream and re-run bin/sync -->

# Text Style

Good prose leaves a skimming reader correct and never bores a careful one. Put the point first and the details after. This law applies to anything a human reads: docs, READMEs, changelogs, design docs, commit messages, and every AI reply. Code obeys WP30–WP36 in `working-principles.instructions.md`. A project may add a domain overlay (typeset mathematics, legal, textbook pedagogy) that tightens these rules; it may not loosen them.

Voice: dry, direct, mean about the engineering, never about the reader.

Rules carry the handle **TS1–TS28** and are **append-only**: downstream repos cite them, so retired numbers are never reused. The audit greps, machine-sign catalog, worked fixes, and sources live in the `prose-style` skill (`.agents/skills/prose-style/SKILL.md`). Load it before auditing a document about to ship.

Eight invariants carry the law:

* **Say something new or get cut.** Every sentence adds information, consequence, or example. (TS1–TS3, TS16)
* **Say it once.** State a claim in full where it is established; every later appearance is a pointer. (TS7)
* **Design the positions.** Topic first, new fact last, main point before exceptions. (TS6, TS11, TS12, TS17, TS20, TS21)
* **Actors act, in the subject's words.** People and devices as subjects, actions as verbs; instructions state the action. (TS5, TS13, TS14, TS18)
* **One name, one meaning.** Every reference resolves to one named thing; comparisons join matching types. (TS8–TS10, TS19)
* **Assertions carry their support.** State conditions and name sources, or drop the claim. (TS4, TS15)
* **Structure follows length.** The skim path leaves a correct model; openings and closings match unit length. (TS27, TS28)
* **Reading is the audit.** Machines list candidates; a reader decides; replies obey the same law as files. (TS22–TS26)

## 1 Cut on sight

TS1. **No two sentences with the same meaning.** Every sentence adds information, consequence, or example; if it restates the previous sentence, delete it. "In other words" and "This means" flag the test.

TS2. **One rhetorical template per section.** "not X, Y", "not only X but also Y", "X alone does not establish Y", "does not certify": each shape once per section, maximum.

TS3. **No filler adjectives or AI vocabulary.** Banned unless a project term of art or statistical claim: crucial, vital, key, powerful, robust, significant/significantly, seamless, inherent, pivotal, comprehensive, delve, leverage, showcase, underscore, facilitate, utilise, furthermore, moreover, notably, additionally, particularly, testament, landscape.

TS4. **Hidden logic becomes explicit.** Where "often", "typically", "generally", or "usually" hides a testable condition, state when it holds and when it does not. Replace ambiguous "while", "as", and "since" with the exact relation (time or contrast). A sentence reporting only state must name the decision or consequence that makes it worth stating.

TS5. **Stay in the subject's words; one image per idea, never explained.** Use the domain's own terms. Mark an analogy before making the move ("as an analogy", "think of this like") or borrow nothing.

TS6. **No em dashes; parentheses carry asides.** Place parentheses beside the word they clarify. A colon introduces, a comma binds apposition, a full stop emphasizes. Separate comma-heavy list items with semicolons. Max one colon per sentence. Keep the en dash for ranges and dates (2015–2024).

## 2 Repetition and names

TS7. **State a claim in full once per document.** Later appearances are cross-references. Full restatement is legal only in the top summary, the user-facing entry point, or at the point of application (warnings at most twice). Deliberate recaps announce themselves with a grep-able marker ("(recall §2.4)", "(standing ruling)").

TS8. **No name before its meaning is available.** Define symbols, identifiers, CLI flags, env vars, and jargon on first use or point to the definition.

TS9. **One name, one meaning; same thing, same name.** Grep the project before coining a name. Never rename one concept across sentences for variety, and never coin a name for something used once.

TS10. **Compare like with like.** Parameters with parameters, magnitudes with magnitudes, functions with functions. "uses X rather than doing Y" is a category error: fix the types.

## 3 Sentences

TS11. **Topic first, new fact last.** Put what the sentence is about at the front and the fact the reader must keep in the stress position at the end. If a trailing phrase corrects how the reader read the start, move it to the front.

TS12. **Under ~25 words.** Go longer only when the dependency between clauses is itself the content.

TS13. **Characters as subjects, actions as verbs.** Prefer concrete actors and finite verbs over nominalisations ("the error converges", not "the error exhibits convergence"; "the designer lowered the gain", not "a lower gain was chosen"). Use passive voice only when the actor is genuinely irrelevant.

TS14. **Keep finite verbs; state instructions as imperatives.** Avoid fragments that force the reader to rebuild the action. Procedural text names the actor, action, and condition ("Run at most four local subagents at once"), not a slogan ("Free tokens spend wall clock").

TS15. **No hand-waving words or invisible authorities.** Cut "clearly", "obviously", "trivially", "simply", "easily", "it can be shown", "it is well known", "studies show", "experts argue". Carry the argument or name the source.

TS16. **No `-ing` significance tails and no padding structures.** Cut trailing participles claiming weight (", thereby ensuring consistency", ", highlighting the need for care"), rule-of-three filler where two items serve, and hedging preambles followed by the assertion anyway.

TS17. **Main point first, exceptions and qualifications after.** Split multi-condition sentences into a list. Never append a contradictory tail ("X, but not Y") or chain relatives so the point survives only inside a subordinate clause.

TS18. **Abstractions do not act.** A discipline, theory, method, literature, objective, or problem cannot ask, want, argue, claim, decide, or care. Make practitioners the actor or turn the field into a location (*in* robust control). Legal subjects: people, devices/signals, and mathematical artifacts with logical predicates only (the theorem proves; the bound bounds).

TS19. **Every reference resolves to one named thing of the right category.** Check `it`, `they`, `this`, `that`, `which`, `there`, `here`, `the latter`. Two candidate antecedents: repeat the noun. A demonstrative takes a noun ("this bound"), never a bare "This is…". Locatives name their container with a matching preposition (*in* a set, *at* a frequency). Test: name the antecedent in three words.

TS20. **No long noun list as subject.** Put the verb within ~5 words of the subject; move lists after the verb.

TS21. **Every paragraph opens on its point, not on the document.** Never open with "This file is…", "This document discusses…", or "These notes cover…". Open on the thing itself.

## 4 Process and structure

TS22. **Reread as the reader once before sending.** Check changed paragraphs for standalone first sentences (TS21), short subject-verb distance (TS20), and named actors (TS13). For high-stakes docs, have an independent reader report stumbles before shipping.

TS23. **Replies are docs.** AI chat replies obey the same rules: first sentence carries the point, then support. No self-narration about your previous message, no achievement lists, no clipped fragments standing in for content.

TS24. **Formatting is not content.** No bold on every term, no "Label: fact" bullet spam, no Title Case headings, no scattered one-line sections, no "Key takeaways" boxes, no emoji. Use bullets for parallel items, tables for comparison or execution, and sentence case for headings.

TS25. **No manual line wraps.** A paragraph is one line; blank lines and headings break it. Tables, lists, code, and diagrams own one line per row. Hand-wrapped prose is permanent diff noise.

TS26. **No chatbot residue.** Cut "Certainly!", "Great question", "I hope this helps", "let me know if you'd like…", and process self-narration ("I kept your wording", "based on the provided sources").

TS27. **Structure follows length.** Units under ~500 words need no opening preview or closing recap. Longer units open with a short preview (conclusion, order, decision — never an announcer) and close by consolidating consequences or decision rules, never paraphrasing.

TS28. **Pass the skim test.** Title, headings, the first sentence of each paragraph, and any front matter (conclusion, request, cost, risk — ordered by importance) must leave a skimming reader with a correct, incomplete model, never a wrong one.

## 5 Overlays

Domain-specific rules (LaTeX display-math conventions, textbook pedagogy, legal or academic house styles) belong in the project holding that work, never here. Promote a rule upstream only when a second project needs it.
