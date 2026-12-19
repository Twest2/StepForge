# AI writing

AI can write your step titles, descriptions and callouts from the
screenshots you recorded. It's off by default. Without it, StepForge still
titles steps by reading the text you clicked.

There are two ways to use it. Claude or Codex (MCP) is recommended: it writes
the best guides. You can also use Ollama or any OpenAI-compatible API. Choose
Ollama on your computer if your screenshots must stay private.

| | [Claude or Codex](#claude-or-codex) (recommended) | [Ollama or OpenAI-compatible API](#ollama-or-openai-compatible-api) |
| --- | --- | --- |
| Runs | With Anthropic or OpenAI | On your computer, your own server, or an API provider |
| Your screenshots go to | The agent's AI provider | Nowhere with local Ollama, otherwise the server you set |
| You use it from | A chat with your agent | The **AI ▾** menu in StepForge |
| Cost | Your agent's plan | Free locally, otherwise your provider's price |

> [!NOTE]
> AI gets things wrong. Read what it wrote before you share a guide.

## Claude or Codex

Claude Code, Codex, Claude Desktop, Cursor and other MCP apps can connect to
StepForge and edit your guides from a chat. You record the steps; the agent
looks at each screenshot and writes the text.

> [!WARNING]
> The agent sends what it reads, including screenshots, to its AI provider
> (Anthropic for Claude, OpenAI for Codex). Your blurs are filled in first, and
> it never gets text you typed while recording.

### Setup

1. In StepForge, open **Settings → AI** and turn on **Let AI agents edit your
   guides**.
2. Under **MCP**, choose **Copy** next to your agent.
3. Connect it:
   - **Claude Code or Codex:** paste the command into a terminal and run it
     once.
   - **Claude Desktop, Cursor and others:** paste the JSON into the app's MCP
     settings (Claude Desktop: **Settings → Developer → Edit Config**), then
     restart the app.

The copied command contains StepForge's location on this computer. If you
move or reinstall StepForge, copy it again. The Microsoft Store version uses
the `stepforge.exe` command, which survives updates.

### Use it

Record a guide as usual, then ask your agent, for example:

> Write the StepForge guide "Untitled guide": give every step a clear title
> and description, add a warning where something can go wrong, group steps
> that belong together as substeps, and finish with a title and short
> introduction.

The guide updates on screen within a couple of seconds if it's open. If you
and the agent change the same thing at once, your edit wins.

An agent can read, create, rewrite and check guides and steps, reorder, nest
and hide steps, set their status, draw annotations, add flowcharts and placeholders, and replace
screenshots with PNG files you point it to. It **can't** delete or see under
blurs, change a placeholder you already have, or read files outside your
library other than ones you give it.

To also let it set up [brand profiles](BRANDING.md#let-an-ai-agent-set-up-your-brand),
turn on **Let AI agents edit brand profiles**.

### Undo what an agent did

Before an agent deletes, moves or adds a step, changes a screenshot or
flowchart, or deletes blocks or annotations, StepForge snapshots the guide
(for example "before agent deletes step 3"). It also takes one before the
agent's first text edit to a guide ("before agent edits text"). To undo, open
**More → Backups & snapshots** and restore the one before the change.

Later text edits in the same agent session, new placeholders and drawn
annotations don't snapshot. If you edit the guide yourself between two
rewrites, make a snapshot first.
A guide an agent deletes goes to the Trash.

Turning off **Let AI agents edit your guides** cuts off every agent at once.
Full detail is in the [privacy policy](PRIVACY.md#optional-ai-agents).

### Troubleshooting

| Problem | Fix |
| --- | --- |
| Agent says access is turned off | Turn on **Settings → AI → Let AI agents edit your guides**. |
| Agent says it can't edit brand profiles | Turn on **Let AI agents edit brand profiles**. |
| Agent can't find StepForge's tools | Run the setup command again and restart the agent. In Claude Code, `claude mcp list` shows whether `stepforge` is connected. |
| Agent can't see screenshots | Turn on **Agents can see screenshots**, and use a model that reads images. |
| The guide on screen didn't change | Close and reopen it. |
| You moved or reinstalled StepForge | Copy the setup command again. |

<a id="ollama"></a>

## Ollama or OpenAI-compatible API

Use Ollama with the steps below, or connect an
[OpenAI-compatible API](#use-your-own-ai-server).

### Setup

1. Install [Ollama](https://ollama.com/download). If you already have it,
   update it: Gemma 4 needs Ollama 0.30.9 or newer.
2. Download a model. Gemma 4 E4B is the best start if you have a graphics card
   with 8 GB or more (see [Recommended models](#recommended-models)):

   ```bash
   ollama pull gemma4:e4b
   ```

3. In StepForge, open **Settings → AI** and turn on **Enable AI**.
4. Set **Model** to `gemma4:e4b`. Leave **Host** as `http://127.0.0.1:11434`.
5. Choose **Test connection**. If the model isn't found, StepForge lists the
   ones you have.

### Use it

Open a guide and choose **AI ▾** in the toolbar:

| Choose | AI writes |
| --- | --- |
| **Write the whole guide** | Every step's title, description and callouts, then the guide's title and description. It can also group steps into substeps and add placeholders for repeated values. |
| **Write the whole step** | The selected step's title, description and callouts |
| **Write the title** / **Write the description** | Just that field |
| **Write the blocks** | The selected step's callouts and code. It may add up to two. |

- **Your writing is kept.** AI polishes text you wrote instead of replacing
  it, and never deletes a block or reorders steps.
- **Undo:** **Ctrl+Z** after one step. After **Write the whole guide**, open
  **More → Backups & snapshots** and restore the one labeled **before AI**.
- **Stop:** while it writes, the button shows progress (**AI · 3/12**).
  Choose it, then **Stop writing**.
- **Language:** AI writes in **Settings → General → Language**. Button names,
  code and placeholders stay as they are.
- **While recording:** turn on **Settings → AI → Auto-document captures** and
  each new step gets text in the background.

Each step takes a few seconds, longer on slower hardware.

With AI on, **Branding → Manage → Advanced CSS → Write with AI** writes CSS
for your HTML exports. See [Write CSS with AI](BRANDING.md#write-css-with-ai).

### Recommended models

A model runs fastest when it fits in your graphics card's memory. Without a
graphics card, stay under about 3 GB.

**These read screenshots**, so they describe what's actually on screen. Start
here if your computer can run them.

| Model | Download | Size | Pick it for |
| --- | --- | --- | --- |
| **Gemma 4 E4B** | `ollama pull gemma4:e4b` | 6.6 GB | The best all-round choice, 8 GB+ graphics card |
| Gemma 4 E2B | `ollama pull gemma4:e2b` | 4.6 GB | Gemma 4 with less graphics memory |
| Gemma 4 12B | `ollama pull gemma4:12b` | 8.0 GB | The most natural writing, 12 GB+ graphics card |
| Gemma 3 4B | `ollama pull gemma3:4b` | 3.4 GB | Modest computers |
| Qwen3-VL 2B | `ollama pull qwen3-vl:2b` | 1.9 GB | The smallest that reads screenshots well |
| Qwen3-VL 4B | `ollama pull qwen3-vl:4b` | 3.3 GB | Small text in busy screenshots |
| Qwen2.5-VL 3B | `ollama pull qwen2.5vl:3b` | 3.2 GB | If Qwen3-VL is slow for you |
| Granite 3.2 Vision 2B | `ollama pull granite3.2-vision:2b` | 2.4 GB | Forms and tables |

**These are text only.** They write from the step title, window name and the
text near your click, so they're less specific.

| Model | Download | Size | Pick it for |
| --- | --- | --- | --- |
| **Llama 3.2 3B** | `ollama pull llama3.2:3b` | 2.0 GB | Clear writing on modest hardware |
| Phi-4 Mini | `ollama pull phi4-mini` | 2.5 GB | Careful wording |
| Llama 3.2 1B | `ollama pull llama3.2:1b` | 1.3 GB | Older computers |
| Gemma 3 1B | `ollama pull gemma3:1b` | 0.8 GB | The fastest, with simpler writing |

Sizes are as of October 2026. StepForge asks Ollama whether a model reads
images, so any vision model from the [Ollama library](https://ollama.com/library)
works.

### Use your own AI server

StepForge works with OpenAI-compatible APIs, from a provider or your own
server (vLLM, LM Studio, LocalAI, LiteLLM Proxy). To use one instead of Ollama,
go to **Settings → AI → AI model**:

1. Set **Provider** to **OpenAI-compatible server**.
2. Set **Server URL** to the address before `/chat/completions`, for example
   `https://llm.internal.example.com/v1`.
3. Set **Model** to the name exactly as the server lists it, including any
   prefix such as `protected.`.
4. If it needs an **API key**, type it and press **Enter**. It's stored
   encrypted and only sent to this server.
5. Turn on **Model can read images** if it does.
6. Choose **Test connection**. If it fails, StepForge says what to fix and
   offers a button for the usual fix. **Details** shows the request and the
   server's reply.

**Temperature** (0 to 2, default 0.2) sets how much the wording varies. Some
models, such as OpenAI's GPT-5 and o3, only accept their own: choose **Model
default** for those.

### What gets sent

StepForge only talks to Ollama on this computer (`127.0.0.1` or `localhost`)
unless you set **Host** to another address.

It sends the step text, the window title and text near your click, and the
screenshot if the model reads images. Screenshots go with your blurs filled
in, and for steps with blurs the text near your click isn't sent. To keep
requests text-only, turn off **Settings → AI → Let the model see
screenshots**.

If you point **Host** at another machine, only use one you trust. Full detail
is in the [privacy policy](PRIVACY.md#optional-ai).

### Troubleshooting

| Problem | Fix |
| --- | --- |
| Test connection can't reach Ollama | Check Ollama is running: `ollama list` should answer. |
| "unable to load model" | Update Ollama. Gemma 4 needs 0.30.9 or newer, Gemma 3 needs 0.30.0. |
| Model not found | Copy the name from `ollama list` exactly, including the tag, such as `:1b`. |
| 401 or 403 from your own server | Check the API key. A 403 can also mean the key can't use that model. |
| "Nothing at … answers chat requests (404)" | Fix **Server URL**: the address before `/chat/completions`, with `/v1` only if your server uses it. |
| "This model doesn't accept a temperature" | Set **Temperature** to **Model default**. |
| AI ▾ items are greyed out | Turn on **Settings → AI → Enable AI**, and select a step for the step actions. |
| Descriptions are vague | Use a model that reads screenshots, or a larger one. |
