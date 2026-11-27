export interface TemplateVars {
  greeting: string;
  founder_name: string;
  product_name: string;
  interview_url: string;
  opt_out_url: string;
  plan_name: string;
  customer_email: string;
}

export interface RenderedEmail {
  subject: string;
  text: string;
}

const DEFAULT_SUBJECT = "Can I ask why you canceled?";

export function renderEmail(source: string, vars: TemplateVars): RenderedEmail {
  const safe = sanitizeVars(vars);
  let text = stripNotes(source);
  if (!safe.opt_out_url) {
    text = text
      .split("\n")
      .filter((line) => !line.includes("{{opt_out_url}}"))
      .join("\n");
  }
  text = substitute(text, safe);
  const lines = text.split("\n");
  let subject = DEFAULT_SUBJECT;
  let bodyLines = lines;
  const first = lines[0];
  if (first?.startsWith("Subject:")) {
    subject = first.slice("Subject:".length).trim() || DEFAULT_SUBJECT;
    bodyLines = lines.slice(1);
    if ((bodyLines[0] ?? "") === "") bodyLines = bodyLines.slice(1);
  }
  const body = bodyLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { subject, text: `${body}\n` };
}

export function greetingName(name: string | null | undefined): string {
  if (!name) return "there";
  const first = name.trim().split(/\s+/)[0];
  if (!first || first.includes("@")) return "there";
  return first.replace(/[<>]/g, "");
}

function stripNotes(source: string): string {
  const lines = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let index = 0;
  while ((lines[index] ?? "").trim().startsWith("#")) index += 1;
  if (index > 0 && (lines[index] ?? "").trim() === "") index += 1;
  return lines.slice(index).join("\n");
}

function substitute(input: string, vars: Record<string, string>): string {
  return input.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) return vars[key] ?? "";
    return match;
  });
}

function sanitizeVars(vars: TemplateVars): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    out[key] = value.replace(/[\r\n]+/g, " ").trim();
  }
  return out;
}
