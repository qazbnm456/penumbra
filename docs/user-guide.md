# From field notes to a checked answer

[Set up Penumbra](configuration.md) first. You can follow the first two sections
without a model. The screenshots use fictional field notes and a sample answer.

![Save material in the Horizon, file related captures together and study the sources.](diagrams/workspace.svg)

## Collect two observations

Paste these notes separately into the **Horizon** so each has its own citation.

> At low tide we counted 18 nests on the north pier. The west bank was underwater.

> Two days later we counted 12 nests on the west bank. We did not revisit the pier.

You can also drop a file on the window or the Mac's island. Penumbra reads text,
Markdown, Word documents (`.docx`), PDFs including scans, web pages and YouTube
captions. It cannot transcribe audio or video. A failed capture stays in the list
with a reason. For a video without captions, supply a transcript you can use.

For a page that requires a login, open **Settings > Browser extension**.
In Chrome, Arc, Brave or Edge, enable Developer mode and use **Load unpacked**
with the folder shown in Settings. Choose **Connect browser** in Penumbra.
Save a link, the rendered page or a selection with its page. Check the confirmation
card to file or undo the capture. While Penumbra is closed, captures wait in the
browser. The extension key lets it add captures and list orbit names.

## Group related sources

Switch from **Star map** to **List** to find recent captures. Give the two
notes distinct titles and file them in one orbit called *Shorebirds*.
On the map, each planet represents an orbit. Its moons are captures.
Drag a planet to move it. Captures you have yet to file circle the center.

**Summarize** uses your model to suggest titles, tags and names mentioned in
the text. Start with a small batch before enabling automatic summaries.
You can file captures by hand, route them to a chosen orbit or use automatic
filing. In automatic mode, related captures can form a new orbit.

Open *Shorebirds*. The **Knowledge graph** groups captures by tag and connects
them through shared names. This example adds a weather log and a survey protocol.
Choose *Tide* to see which observations depend on the tide. If the graph looks
sparse, check whether the captures have summaries or share tags.

![The Shorebirds graph connects four captures through Tide, West bank and North pier.](images/graph.png)

To search across orbits, move the pointer to the bottom edge of the Horizon.
Choose a tag or a planet to narrow the question. Preview the selected sources
before sending the question to the model. Orbit questions stay with their
conversation. Other Horizon questions have a separate history.

## Study an orbit

Choose **Study** and ask *Where did we record the most nests?* Select the
citation beside *18 nests*. **References** shows the quoted passage.
Open the source on the left to read the rest of the survey.

![The answer compares 18 nests with 12. References highlights the north pier passage.](images/references.png)

Now ask *Does that prove there were more birds at the pier on the same day?*
The notes count nests on different days. A citation can point to the right
passage and still support a weaker claim than the answer makes.

- A verified citation means the source and location exist. A separate check compares the quote with the passage.
- Review warnings about changes in units, dates or certainty. Check the claim even when no warning appears.
- Earlier answers help interpret follow-ups. Save an answer as a note to edit it. Promote the note to a source only if you want future answers to cite it.

Open **Trajectory** to inspect a running request or use **Stop** to cancel it.
If an answer is incomplete, try **Edit question** to narrow it. **Try again**
starts another model run.

## Make a guide or podcast

Use **Studio** to generate a summary, FAQ, timeline or single insight. Copy
what you need before leaving. The orbit keeps its overview and flags it when
sources change. Generating a guide again reads the current sources.

![The Podcast tab offers Short, Medium and Long before generation.](images/podcast.png)

Open **Podcast**, choose a length and select **Generate podcast**.
The model writes a two-host script. The [voice provider](configuration.md#voices-and-language)
then reads it aloud. Select a timed transcript line to jump to that passage.
Download an episode before regenerating it. The new recording replaces the
one stored for that orbit.

## Take your work with you

Use **Copy** for Markdown from one answer, overview or guide. **Export** above
the chat saves the orbit as a Markdown file. Print with Cmd+P or Ctrl+P to
include a reference list.

**Settings > Export everything** creates a ZIP with a Markdown vault, bookmarks,
audio, data and a manifest. Keep the archive private. It contains your sources.

[All guides](README.md)
