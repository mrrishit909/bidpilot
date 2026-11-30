# Prompt to recreate the walkthrough as a Claude.ai Artifact

Paste the prompt below into Claude.ai. The result should match `walkthrough/standalone.html` in behaviour; the exact layout may differ.

```
Build one self-contained HTML artifact (inline CSS and JavaScript, no external requests, no libraries) called
"BidPilot walkthrough: does the bid still hold after the amendment?"

Audience: a proposal lead at a small IT services contractor. All data is synthetic and must be labeled as fictional
and as a recorded illustration, not a live analysis.

It is a four-step stepper with Back and Next buttons and a row of step buttons. Moving between steps puts focus on the
step heading and announces "Step N of 4" in a polite live region.

Step 1, "One clause, two versions": show clause L.3 as two paper-like sheets, Original (issued Nov 9, 2026, page 34 of
60) and Amendment 0002 (issued Nov 24, 2026, page 34 of 62). A toggle button "Show what Amendment 0002 changed" marks
removed words struck through in the original and added words underlined in the amendment. Compute the marks with a
word-level longest-common-subsequence diff of these two texts, do not hard-code them:

Original: "L.3 Offers are due by 2:00 PM Eastern Time on December 11, 2026. Questions shall be submitted in writing no
later than November 27, 2026. Offers shall be submitted through the Authority's supplier portal; emailed or
hand-delivered offers will not be considered. Resumes for key personnel shall not exceed two (2) pages each."

Amended: "L.3 Offers are due by 4:00 PM Eastern Time on December 18, 2026. Questions shall be submitted in writing no
later than December 4, 2026. Offers shall be submitted through the Authority's supplier portal; emailed or
hand-delivered offers will not be considered. Resumes for key personnel shall not exceed three (3) pages each. Each
offer shall include a copy of every certification required by C.5."

Step 2, "What changed": derive from the same diff a list of the obligations that changed, one entry per sentence of
the amended text that contains a changed run, with "Was ... now ..." or "Added: ...". It should find four: the offer
deadline, the question deadline, the resume page limit, and the new sentence about certifications.

Step 3, "Can we prove it?": show section C.5 with two requirements. C.5(a): "The Offeror shall propose one (1) Service
Desk Manager holding a current ITIL 4 Foundation certificate." C.5(b): "The Offeror shall propose one (1) Information
Security Lead holding a current CompTIA Security+ certification, or an equivalent baseline certification accepted by
the Contracting Officer in writing." Two buttons select a requirement; the selected one is highlighted in the page
text and a finding appears. C.5(a) is supported: ITIL 4 Foundation certificate on file, valid to 2027-03-14. C.5(b)
is not supported: no Security+ certificate on file; the nearest item is a Network+ certificate that expired
2025-08-02, which is not a match.

Step 4, "Decide": a select to choose an owner for the Security+ gap (three fictional names) and two radio options,
"Keep staff on the bid" and "Stop work on this bid". Show a summary: the decision, the approved fact, the open gap
with its owner (warn if no owner is chosen), and that offers are due Fri, Dec 18, 2026, 4:00 PM ET with the
original Dec 11 date superseded but still on record. State that the tool never decides and never submits an offer.

Design: cool paper white background (#F4F6FA), ink text (#14213A), cobalt for actions and additions (#1F45C4), a pale
cobalt wash for highlights (#E6ECFB), oxide red for deletions and gaps (#9A3412). Serif for document text and
headings, sans-serif for controls. White document sheets with a hairline border. No images, logos, testimonials or
metrics. Every status carries a word, not only a colour. Targets at least 44px tall. Visible focus outlines. All
controls are native buttons, selects and radios so the page is fully keyboard operable. Under
prefers-reduced-motion, no transitions. It must work at 360px wide with no horizontal scrolling.
```
