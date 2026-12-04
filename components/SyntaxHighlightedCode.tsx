"use client";

import { useEffect, useState } from "react";
import { ensureLanguageRegistered, isLanguageRegistered, SyntaxHighlighter, vs, vscDarkPlus } from "@/lib/syntax-highlight";
import { useTheme } from "@/hooks/useTheme";

interface Props {
  code: string;
  lang: string;
}

function PlainCode({ code }: { code: string }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: "11px 13px",
        fontSize: "var(--chat-code-font-size)",
        lineHeight: 1.62,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        color: "var(--text)",
        backgroundColor: "var(--bg-code)",
        fontFamily: "var(--font-mono)",
      }}
    >
      {code}
    </pre>
  );
}

export function SyntaxHighlightedCode({ code, lang }: Props) {
  const { isDark } = useTheme();
  const [ready, setReady] = useState(() => isLanguageRegistered(lang));
  const showLineNumbers = code.split("\n").length >= 6;

  useEffect(() => {
    let cancelled = false;
    setReady(isLanguageRegistered(lang));
    const promise = ensureLanguageRegistered(lang);
    if (promise) {
      promise.then(() => { if (!cancelled) setReady(true); });
    }
    return () => { cancelled = true; };
  }, [lang]);

  if (!ready) {
    return <PlainCode code={code} />;
  }

  return (
    <SyntaxHighlighter
      language={lang || "text"}
      style={isDark ? vscDarkPlus : vs}
      showLineNumbers={showLineNumbers}
      lineNumberStyle={{
        color: "var(--text-dim)",
        opacity: 0.55,
        minWidth: "2.25em",
        paddingRight: "1em",
        fontStyle: "normal",
        userSelect: "none",
      }}
      customStyle={{
        margin: 0,
        padding: "11px 13px",
        fontSize: "var(--chat-code-font-size)",
        lineHeight: 1.62,
        borderRadius: 0,
        backgroundColor: "var(--bg-code)",
      }}
      codeTagProps={{ style: { fontFamily: "var(--font-mono)" } }}
    >
      {code}
    </SyntaxHighlighter>
  );
}
