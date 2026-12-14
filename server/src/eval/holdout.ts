// Not used for tuning. Run only after the retrieval settings are chosen.
export const HOLDOUT_ANSWERABLE: [string, string][] = [
  ["how many days can I be off when I have the flu", "sick"],
  ["what are the mandatory working hours", "hours"],
  ["how early should I book my plane ticket", "travel"],
  ["how soon must I tell IT that my phone went missing", "lostdevice"],
  ["money available for online courses", "training"],
  ["when is the monthly bill sent out", "invoice"],
  ["what happens to my access after cancelling", "cancel"],
  ["how long does the trial period last for new staff", "probation"],
];

export const HOLDOUT_UNANSWERABLE: string[] = [
  "is there a pet insurance benefit",
  "what time does the gym open",
];