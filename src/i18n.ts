// Regional languages. With a real model the agents write in the customer's language themselves;
// these templates are what mock mode sends, so the language path can be tested without a model.
export const LANGUAGES: Record<string, string> = {
  en: "English",
  hi: "हिन्दी (Hindi)",
  mr: "मराठी (Marathi)",
  ta: "தமிழ் (Tamil)",
  bn: "বাংলা (Bengali)",
  te: "తెలుగు (Telugu)",
  kn: "ಕನ್ನಡ (Kannada)",
  gu: "ગુજરાતી (Gujarati)",
};

/** "₹1,20,000" for rupees (Indian grouping); "USD 1,200" style for anything else. */
export function formatMoney(amount: number | string, currency = "INR") {
  const n = Number(amount);
  if (!Number.isFinite(n)) return String(amount);
  return currency === "INR" ? `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}` : `${currency} ${n.toLocaleString("en-US")}`;
}

type Key = "ack" | "request_documents" | "under_review" | "settled" | "approved" | "declined" | "reminder" | "progress_update";
type Vars = Record<string, string | number>;

const T: Record<string, Partial<Record<Key, [string, string]>>> = {
  en: {
    ack: ["{Case} {id} received", "Dear {name}, we have received your {case} {id} and are reviewing it now."],
    request_documents: ["{Case} {id}: a few items needed", "Dear {name}, to continue we need: {missing}. Send all of them together and we will pick it up straight away."],
    under_review: ["{Case} {id}: in review", "Dear {name}, a specialist is reviewing your {case}. We will be in touch."],
    settled: ["{Case} {id}: {payout} confirmed", "Dear {name}, we have approved {money}. Your {payout} is on its way."],
    approved: ["{Case} {id}: approved", "Dear {name}, good news: your {case} has been approved."],
    declined: ["{Case} {id}: our decision", "Dear {name}, we are sorry we cannot approve this {case}: {reason} Reply to this message if you would like the decision reviewed."],
    reminder: ["{Case} {id}: still waiting for a few items", "Dear {name}, a reminder that we still need: {missing}."],
    progress_update: ["{Case} {id}: an update", "Dear {name}, your {case} is still being worked on. We will be in touch as soon as we have news."],
  },
  hi: {
    ack: ["{id}: प्राप्त हुआ", "प्रिय {name}, हमें आपका {case} {id} मिल गया है और हम इसकी समीक्षा कर रहे हैं।"],
    request_documents: ["{id}: कुछ दस्तावेज़ चाहिए", "प्रिय {name}, आगे बढ़ने के लिए हमें ये चाहिए: {missing}। सभी एक साथ भेजें, हम तुरंत काम शुरू करेंगे।"],
    under_review: ["{id}: समीक्षा जारी है", "प्रिय {name}, एक विशेषज्ञ आपके {case} की समीक्षा कर रहे हैं। हम जल्द संपर्क करेंगे।"],
    settled: ["{id}: भुगतान की पुष्टि", "प्रिय {name}, हमने {money} स्वीकृत किए हैं। भुगतान भेजा जा रहा है।"],
    approved: ["{id}: स्वीकृत", "प्रिय {name}, खुशखबरी: आपका {case} स्वीकृत हो गया है।"],
    declined: ["{id}: हमारा निर्णय", "प्रिय {name}, खेद है कि हम यह {case} स्वीकृत नहीं कर सकते: {reason} निर्णय की समीक्षा के लिए इस संदेश का उत्तर दें।"],
    reminder: ["{id}: कुछ दस्तावेज़ अभी बाकी हैं", "प्रिय {name}, याद दिला दें कि हमें अभी भी चाहिए: {missing}।"],
    progress_update: ["{id}: अपडेट", "प्रिय {name}, आपके {case} पर काम चल रहा है। कोई खबर मिलते ही हम संपर्क करेंगे।"],
  },
  mr: {
    ack: ["{id}: मिळाला", "प्रिय {name}, आम्हाला तुमचा {case} {id} मिळाला आहे आणि आम्ही त्याचे पुनरावलोकन करत आहोत."],
    request_documents: ["{id}: काही कागदपत्रे हवी आहेत", "प्रिय {name}, पुढे जाण्यासाठी आम्हाला हे हवे आहे: {missing}. सर्व एकत्र पाठवा, आम्ही लगेच काम सुरू करू."],
    under_review: ["{id}: पुनरावलोकन सुरू आहे", "प्रिय {name}, एक तज्ज्ञ तुमच्या {case} चे पुनरावलोकन करत आहेत. आम्ही लवकरच संपर्क करू."],
    settled: ["{id}: रक्कम मंजूर", "प्रिय {name}, आम्ही {money} मंजूर केले आहेत. रक्कम पाठवली जात आहे."],
    approved: ["{id}: मंजूर", "प्रिय {name}, आनंदाची बातमी: तुमचा {case} मंजूर झाला आहे."],
    declined: ["{id}: आमचा निर्णय", "प्रिय {name}, क्षमस्व, आम्ही हा {case} मंजूर करू शकत नाही: {reason} निर्णयाचे पुनरावलोकन हवे असल्यास या संदेशाला उत्तर द्या."],
    reminder: ["{id}: काही कागदपत्रे अजून बाकी", "प्रिय {name}, आठवण म्हणून: आम्हाला अजूनही हवे आहे: {missing}."],
    progress_update: ["{id}: अपडेट", "प्रिय {name}, तुमच्या {case} वर काम सुरू आहे. काही कळताच आम्ही संपर्क करू."],
  },
};

function fill(text: string, vars: Vars) {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => {
    if (k === "Case") return String(vars.case ?? "").replace(/^./, (c) => c.toUpperCase());
    return String(vars[k] ?? "");
  });
}

/** Mock-mode text in the customer's language, falling back to English for languages without templates. */
export function say(language: string, key: Key, vars: Vars) {
  const [, body] = T[language]?.[key] ?? T.en[key]!;
  return fill(body, vars);
}

export function message(language: string, key: Key, vars: Vars) {
  const [subject, body] = T[language]?.[key] ?? T.en[key]!;
  return { subject: fill(subject, vars), body: fill(body, vars) };
}
