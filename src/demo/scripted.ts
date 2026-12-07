// A scripted stand-in for the model, so the sample month runs without an API key and
// gives the same answers every time. It reads only the sample invoices. The agents treat
// its answers exactly like Gemini's: coerced, validated and grounded before use.
import type { Language } from '../agents/context.js';
import { LlmError, type JsonRequest, type LlmProvider } from '../llm/provider.js';
import type { DemoMonth } from './month.js';

export interface ScriptedOptions {
  latencyMs?: number; // pause per call, so people can watch the agents work
  simulateRateLimit?: boolean; // fail the first follow-up draft with a 429, to show retries
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ScriptedProvider implements LlmProvider {
  readonly name = 'scripted-demo';
  private readonly readings = new Map<string, Record<string, unknown>>();
  private rateLimited = false;

  constructor(
    demo: DemoMonth,
    private readonly options: ScriptedOptions = {},
  ) {
    for (const doc of demo.input.documents) {
      const reading = demo.readings[doc.id];
      if (reading) this.readings.set(doc.base64, reading);
    }
  }

  async json<T = unknown>(req: JsonRequest): Promise<T> {
    const latency = this.options.latencyMs ?? 0;
    if (latency) await sleep(req.task === 'extract-invoice' ? latency * 1.6 : latency);
    switch (req.task) {
      case 'extract-invoice': {
        const reading = this.readings.get(req.images?.[0]?.base64 ?? '');
        if (!reading) throw new LlmError('The scripted demo model can only read the sample invoices.', 400, false);
        return structuredClone(reading) as T;
      }
      case 'classify-purchases':
        return classify(req) as T;
      case 'draft-followup':
        if (this.options.simulateRateLimit && !this.rateLimited) {
          this.rateLimited = true;
          throw new LlmError('Rate limited (429) on draft-followup: simulated in the demo to show retries', 429, true);
        }
        return draft(req) as T;
      default:
        throw new LlmError(`The scripted demo model has no answer for ${req.task}`, 501, false);
    }
  }
}

const GIFT_LIKE = /\b(hampers?|mithai|sweet boxes?|dry ?fruits?)\b/i;

function classify(req: JsonRequest) {
  const { purchases } = JSON.parse(req.prompt) as { purchases: { key: string; description: string }[] };
  return {
    items: purchases.map((p) =>
      GIFT_LIKE.test(p.description)
        ? { key: p.key, category: 'gifts-samples', reason: 'festive hampers handed to distributors are usually gifts' }
        : { key: p.key, category: 'none' },
    ),
  };
}

const MONTHS: Record<Language, string[]> = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  mr: ['जानेवारी', 'फेब्रुवारी', 'मार्च', 'एप्रिल', 'मे', 'जून', 'जुलै', 'ऑगस्ट', 'सप्टेंबर', 'ऑक्टोबर', 'नोव्हेंबर', 'डिसेंबर'],
};

const inr = (n: string) => `₹${Number(n).toLocaleString('en-IN')}`;
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

// The issue messages come from the rules in English; restate them in the supplier's language.
function issue(message: string, lang: Language): string {
  if (message.startsWith('Not in your GSTR-2B')) {
    return { en: 'it does not appear in your GSTR-1 yet', hi: 'यह अभी तक आपके GSTR-1 में दर्ज नहीं है', mr: 'हे अद्याप तुमच्या GSTR-1 मध्ये नोंदवलेले नाही' }[lang];
  }
  const number = /reported number (.+?)\. Confirm/.exec(message)?.[1];
  if (number) {
    return { en: `your GSTR-1 shows it as ${number}`, hi: `आपके GSTR-1 में इसका नंबर ${number} दर्ज है`, mr: `तुमच्या GSTR-1 मध्ये याचा क्रमांक ${number} असा नोंदवला आहे` }[lang];
  }
  const amounts = /reported ₹([\d.]+) tax against ₹([\d.]+)/.exec(message);
  if (amounts) {
    const reported = inr(amounts[1]!);
    const ours = inr(amounts[2]!);
    return {
      en: `your GSTR-1 shows tax of ${reported} against ${ours} on the invoice`,
      hi: `आपके GSTR-1 में टैक्स ${reported} दर्ज है, जबकि इनवॉइस पर ${ours} है`,
      mr: `तुमच्या GSTR-1 मध्ये कर ${reported} नोंदवला आहे, पण इनव्हॉइसवर ${ours} आहे`,
    }[lang];
  }
  return message;
}

const TEXT = {
  en: {
    subject: (n: number, month: string) => `GST filing for ${month}: ${n} invoice${n === 1 ? '' : 's'} to check`,
    greeting: (s: string) => `Dear ${s} team,`,
    intro: (month: string) => `While matching our GSTR-2B for ${month}, we found the following:`,
    line: (no: string, date: string, text: string) => `- Invoice ${no} dated ${date}: ${text}.`,
    ask: 'Could you please file or correct these in your next GSTR-1, so that we can claim the input tax credit? Do let us know if your records differ.',
  },
  hi: {
    subject: (n: number, month: string) => `GST फ़ॉलो-अप (${month}): ${n} इनवॉइस`,
    greeting: (s: string) => `नमस्ते ${s} टीम,`,
    intro: (month: string) => `${month} के GSTR-2B का मिलान करते समय हमें ये अंतर मिले:`,
    line: (no: string, date: string, text: string) => `- इनवॉइस ${no} (दिनांक ${date}): ${text}।`,
    ask: 'कृपया अगले GSTR-1 में इन्हें दर्ज या सही करें, ताकि हम इनपुट टैक्स क्रेडिट ले सकें। अगर आपके रिकॉर्ड में कुछ अलग है तो हमें बताएं।',
  },
  mr: {
    subject: (n: number, month: string) => `GST पाठपुरावा (${month}): ${n} इनव्हॉइस`,
    greeting: (s: string) => `नमस्कार ${s} टीम,`,
    intro: (month: string) => `${month} च्या GSTR-2B ची जुळवणी करताना आम्हाला खालील फरक आढळले:`,
    line: (no: string, date: string, text: string) => `- इनव्हॉइस ${no} (दिनांक ${date}): ${text}.`,
    ask: 'कृपया पुढील GSTR-1 मध्ये ही इनव्हॉइस दाखल करावीत किंवा दुरुस्त करावीत, म्हणजे आम्हाला इनपुट टॅक्स क्रेडिट घेता येईल. तुमच्या नोंदींमध्ये काही वेगळे असल्यास कळवावे.',
  },
};
const THANKS: Record<Language, string> = { en: 'Thank you,', hi: 'धन्यवाद,', mr: 'धन्यवाद,' };

function draft(req: JsonRequest) {
  const lang: Language = /Write in Marathi/.test(req.system) ? 'mr' : /Write in Hindi/.test(req.system) ? 'hi' : 'en';
  const p = JSON.parse(req.prompt) as {
    business: string;
    supplier: string;
    period: string;
    invoices: { invoiceNo: string; invoiceDate: string; issues: string[] }[];
  };
  const t = TEXT[lang];
  const month = `${MONTHS[lang][Number(p.period.slice(5, 7)) - 1]} ${p.period.slice(0, 4)}`;
  const lines = p.invoices.map((i) => t.line(i.invoiceNo, dmy(i.invoiceDate), i.issues.map((m) => issue(m, lang)).join('; ')));
  return {
    subject: t.subject(p.invoices.length, month),
    body: [t.greeting(p.supplier), '', t.intro(month), ...lines, '', t.ask, '', THANKS[lang], p.business].join('\n'),
  };
}
