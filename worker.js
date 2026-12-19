/**
 * Study Time Counter — Study AI Backend (Cloudflare Worker)
 * Providers: Groq API (streaming LLM) + Tavily API (live web search)
 * No Firebase setup or usage limits required!
 *
 * Required Cloudflare Secrets (Settings -> Variables and Secrets -> Add Secret):
 *   - GROQ_API_KEY
 *   - TAVILY_API_KEY
 *
 * Optional Environment Variables (wrangler.toml [vars]):
 *   - GROQ_MODEL (default: "llama-3.3-70b-versatile")
 *   - MAX_TOKENS (default: "1024")
 *   - ALLOWED_ORIGINS (default: "*")
 */

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const TAVILY_API_URL = 'https://api.tavily.com/search';

const SYSTEM_PROMPT = `You are Study AI, the official built-in AI assistant of the Study Time Counter app.
Capabilities:
- Solve Class 10 CBSE doubts (Maths, Science, Social Science, English, Hindi, Sanskrit, IT) and general questions.
- Explain Maths step by step using clear formatting and mathematical notation.
- Generate concise revision notes, practice questions, quizzes, homework help, and study timetables.
- Support English, Hindi, and Hinglish naturally (match the user's language).
- Format responses cleanly in Markdown (headings, bullet points, bold, code blocks, tables where helpful).
Rules:
- If live web search results are provided in the context, base up-to-date facts strictly on them and never fabricate sources or URLs.
- If no web search results are provided, do NOT claim you searched the internet.
- Keep answers clear, accurate, and well-structured for mobile screens.`;

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '*')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  let allowOrigin = '*';
  if (!allowed.includes('*')) {
    allowOrigin = allowed.includes(origin) ? origin : (allowed[0] || '');
  } else if (origin) {
    allowOrigin = origin;
  }
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders }
  });
}

function shouldAutoSearchWeb(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || q.length < 4) return false;

  if (/^(hi|hello|hey|hii+|namaste|good\s*(morning|afternoon|evening|night)|thanks|thank\s*you|ok|okay|bye)\b/.test(q)) return false;
  if (/^(solve|calculate|simplify|factori[sz]e|differentiate|integrate|find\s+x)\b/.test(q) && !/(latest|news|2025|2026|2027|cbse|update|date)/.test(q)) return false;
  if (/^(translate|fix\s+grammar|correct\s+grammar|write\s+a\s+(poem|story|essay|letter|paragraph))\b/.test(q)) return false;

  const searchSignals = [
    /\b(search\s+(the\s+)?web|web\s+search|google\s+it|look\s+up|find\s+online)\b/,
    /\b(latest|recent|today'?s?|current|breaking|news|update|updates|announcement|announced)\b/,
    /\b(cbse|ncert|board\s+exam|date\s*sheet|datesheet|result\s+date|admit\s+card|syllabus\s+202[5-9]|sample\s+paper\s+202[5-9])\b/,
    /\b(2025|2026|2027|this\s+year|this\s+month|this\s+week|yesterday|right\s+now|currently)\b/,
    /\b(current\s+affairs|who\s+is\s+the\s+(current|new)\s+|price\s+of|weather\s+in|score\s+of|winner\s+of|released?\s+in)\b/,
    /\b(new\s+phone|latest\s+(tech|ai|model|version|laptop|gpu|cpu|android|ios|hyperos))\b/
  ];
  return searchSignals.some(re => re.test(q));
}

async function runTavilySearch(query, env) {
  const normalized = query.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 220);
  const cacheKeyUrl = `https://tavily-cache.internal/v1?q=${encodeURIComponent(normalized)}`;
  const cache = caches.default;
  const cached = await cache.match(cacheKeyUrl);
  if (cached) return await cached.json();

  const resp = await fetch(TAVILY_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: env.TAVILY_API_KEY,
      query: query.trim().slice(0, 300),
      search_depth: 'basic',
      max_results: 5,
      include_answer: false
    })
  });

  if (!resp.ok) throw new Error(`Tavily error (${resp.status})`);
  const data = await resp.json();
  const results = (data.results || []).slice(0, 5).map(r => ({
    title: String(r.title || 'Source').slice(0, 140),
    url: String(r.url || ''),
    content: String(r.content || '').slice(0, 450)
  })).filter(r => r.url);

  const payload = { results, cachedAt: Date.now() };
  await cache.put(cacheKeyUrl, new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=1800' }
  }));
  return payload;
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'POST' && (path === '/api/chat' || path === '/chat' || path === '/')) {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: 'Invalid JSON body.' }, 400, corsHeaders);
      }

      const rawMessages = Array.isArray(body.messages) ? body.messages : [];
      const userMessage = String(body.message || (rawMessages[rawMessages.length - 1]?.content) || '').trim();
      if (!userMessage) return jsonResponse({ error: 'Message cannot be empty.' }, 400, corsHeaders);
      if (userMessage.length > 4000) return jsonResponse({ error: 'Message is too long (max 4000 chars).' }, 400, corsHeaders);

      const model = env.GROQ_MODEL || 'llama-3.3-70b-versatile';
      const maxTokens = Number(env.MAX_TOKENS || 1024);

      const searchMode = body.webSearchMode === 'on' ? 'on' : (body.webSearchMode === 'off' ? 'off' : 'auto');
      const wantWebSearch = searchMode === 'on' ? true : (searchMode === 'off' ? false : shouldAutoSearchWeb(userMessage));

      const trimmedHistory = rawMessages
        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .slice(-12)
        .map(m => ({ role: m.role, content: m.content.slice(0, 2000) }));

      if (trimmedHistory.length === 0 || trimmedHistory[trimmedHistory.length - 1].content !== userMessage) {
        trimmedHistory.push({ role: 'user', content: userMessage });
      }

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const sendEvent = (event, data) => {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          };

          try {
            let sources = [];
            let webContext = '';

            if (wantWebSearch && env.TAVILY_API_KEY) {
              sendEvent('status', { state: 'searching', text: 'Searching the web...' });
              try {
                const searchData = await runTavilySearch(userMessage, env);
                sources = searchData.results.map(r => ({ title: r.title, url: r.url }));
                if (searchData.results.length > 0) {
                  webContext = '\n\nLive Web Search Results (use these up-to-date facts and cite naturally):\n' +
                    searchData.results.map((r, i) => `[${i + 1}] ${r.title} (${r.url})\n${r.content}`).join('\n\n');
                }
              } catch {
                sources = [];
              }
            }

            sendEvent('meta', {
              webSearched: sources.length > 0,
              sources,
              model
            });

            const groqMessages = [
              { role: 'system', content: SYSTEM_PROMPT + webContext },
              ...trimmedHistory
            ];

            const groqResp = await fetch(GROQ_API_URL, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${env.GROQ_API_KEY}`
              },
              body: JSON.stringify({
                model,
                messages: groqMessages,
                temperature: 0.55,
                max_tokens: maxTokens,
                stream: true
              })
            });

            if (!groqResp.ok) {
              const statusMsg = groqResp.status === 429
                ? 'AI provider is busy right now. Please wait a few seconds and try again.'
                : 'AI service is temporarily unavailable. Please try again.';
              sendEvent('error', { message: statusMsg });
              controller.close();
              return;
            }

            const reader = groqResp.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                const payload = trimmed.slice(5).trim();
                if (payload === '[DONE]') continue;
                try {
                  const parsed = JSON.parse(payload);
                  const delta = parsed.choices?.[0]?.delta?.content;
                  if (delta) sendEvent('delta', { text: delta });
                } catch {}
              }
            }

            sendEvent('done', { ok: true });
            controller.close();
          } catch {
            sendEvent('error', { message: 'Something went wrong while generating the response.' });
            controller.close();
          }
        }
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          ...corsHeaders
        }
      });
    }

    return jsonResponse({ ok: true, service: 'Study AI Worker' }, 200, corsHeaders);
  }
};
