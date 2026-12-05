export function resolveProvider(env = process.env) {
  if (env.LLM_API_KEY && env.LLM_BASE_URL) {
    return { name: "custom", key: env.LLM_API_KEY, base: env.LLM_BASE_URL, model: env.LLM_MODEL || "gpt-4o-mini" };
  }
  if (env.OPENAI_API_KEY || env.LLM_API_KEY) {
    return { name: "openai", key: env.OPENAI_API_KEY || env.LLM_API_KEY,
      base: env.LLM_BASE_URL || "https://api.openai.com/v1", model: env.LLM_MODEL || "gpt-4o-mini" };
  }
  if (env.GEMINI_API_KEY) {
    return { name: "gemini", key: env.GEMINI_API_KEY, base: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: env.LLM_MODEL || "gemini-2.5-flash" };
  }
  return { name: "deterministic" };
}

// A network chunk may end inside a UTF-8 character or SSE event.
async function* events(body) {
  let pending = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(pending))) {
      const event = pending.slice(0, boundary.index);
      pending = pending.slice(boundary.index + boundary[0].length);
      const data = event.split(/\r?\n/).filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trimStart()).join("\n");
      if (data === "[DONE]") return;
      if (data) yield JSON.parse(data);
    }
  }
}

export async function streamCompletion({ provider, messages, tools, signal, onText, executeTool }) {
  const url = provider.base.replace(/\/+$/, "").replace(/\/chat\/completions$/, "") + "/chat/completions";
  for (let round = 0; round < 4; round++) {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method: "POST", signal, headers: { Authorization: "Bearer " + provider.key, "Content-Type": "application/json" },
      body: JSON.stringify({ model: provider.model, messages, tools, tool_choice: "auto", stream: true, temperature: 0.2 })
    });
    if (!response.ok) throw new Error("LLM HTTP " + response.status);
    let message;
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
      const calls = [];
      let content = "", finished = false;
      for await (const event of events(response.body)) {
        if (event.error) throw new Error("LLM stream error");
        const choice = event.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finished = true;
        const delta = choice.delta || {};
        if (delta.content) { content += delta.content; onText(delta.content); }
        for (const part of delta.tool_calls || []) {
          const call = calls[part.index] ||= { id: "", type: "function", function: { name: "", arguments: "" } };
          call.id += part.id || "";
          call.function.name += part.function?.name || "";
          call.function.arguments += part.function?.arguments || "";
          if (part.extra_content) call.extra_content = part.extra_content;
        }
      }
      if (!finished) throw new Error("Incomplete LLM stream");
      message = { role: "assistant", content, tool_calls: calls };
    } else {
      message = (await response.json()).choices?.[0]?.message;
      if (!message) throw new Error("Empty LLM response");
      if (message.content) onText(message.content);
    }
    if (!message.tool_calls?.length) {
      if (!message.content) onText("Copy that. Standing by.");
      return;
    }
    onText(" ");
    messages.push(message);
    for (const call of message.tool_calls) {
      signal.throwIfAborted();
      const result = executeTool(call.function.name, JSON.parse(call.function.arguments || "{}"));
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  onText("Please check the board for the actions recorded so far.");
}
