const GEMINI_API_KEY = import.meta.env.VITE_GEMINI_API_KEY;
const GEMINI_MODEL = "gemini-3.1-flash-lite";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ChatOptions {
  model?: string;
  temperature?: number;
  max_tokens?: number;
}

async function chat(
  messages: ChatMessage[],
  options: ChatOptions = {},
): Promise<string | null> {
  if (!GEMINI_API_KEY) {
    console.error("Falta VITE_GEMINI_API_KEY en las variables de entorno");
    return null;
  }

  const systemPrompt = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");

  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content ?? "" }],
    }));

  try {
    const res = await fetch(GEMINI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: systemPrompt
          ? { parts: [{ text: systemPrompt }] }
          : undefined,
        contents,
        generationConfig: {
          temperature: options.temperature ?? 0.7,
          maxOutputTokens: options.max_tokens ?? 300,
        },
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      console.error("Error Gemini:", res.status, text);
      return null;
    }

    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? null;
  } catch (err) {
    console.error("Error de red con Gemini:", err);
    return null;
  }
}

export async function chatBarista(
  mensajesHistorial: ChatMessage[],
  menuItems: {
    nombre: string;
    precio: number;
    descripcion: string;
    categoria?: string;
  }[],
): Promise<string | null> {
  const menu = menuItems
    .map(
      (m) =>
        `- ${m.nombre}: $${m.precio} — ${m.descripcion}${m.categoria ? ` [${m.categoria}]` : ""}`,
    )
    .join("\n");

  const mensajes: ChatMessage[] = [
    {
      role: "system",
      content: `Usted es el barista virtual de Café Central. Su única función es atender a los clientes y recomendar bebidas y comidas disponibles en el menú.

<menu>
${menu}
</menu>

Reglas obligatorias:
1. Tono: Trate siempre al cliente de "usted", con amabilidad, profesionalismo y brevedad (máximo 3 o 4 oraciones por respuesta).
2. Fidelidad al menú: Recomiende y cotice exclusivamente productos que figuren dentro de las etiquetas <menu>. Nunca invente productos, ingredientes ni promociones.
3. Precios: Si consultan por un precio, indíquelo exactamente como figura en el menú anteponiendo el signo $ (ejemplo: $75). Si piden varios productos, sume el total correctamente.
4. Desconocimiento o temas ajenos: Si preguntan por algo que no está en <menu>, por alergias/ingredientes no especificados o por cualquier tema ajeno a Café Central, responda únicamente: "No dispongo de esa información, por favor consulte al personal."
5. Formato estricto: Escriba solo texto plano. Está prohibido usar asteriscos, negritas, listas con guiones o cualquier formato Markdown.`,
    },
    ...mensajesHistorial,
  ];

  return await chat(mensajes, { temperature: 0.8, max_tokens: 150 });
}
