// Open banking (PSD2) transactions carry no category, so assign a coarse Plaid-style primary category
// from merchant/description keywords. Heuristic and EU-flavoured; users can override via transactions.user_category.
const RULES: [string, RegExp][] = [
  ["INCOME", /\b(salaris|salary|lønn|loon|payroll|wages|uitkering|belastingdienst.*terug|dividend)\b/i],
  ["GROCERIES", /albert heijn|\bah\b|jumbo|lidl|aldi|plus supermarkt|dirk|picnic|coop|spar\b|rema ?1000|kiwi|meny\b|bunnpris|carrefour|tesco|rewe|edeka|delhaize|colruyt|ekoplaza/i],
  ["FOOD_AND_DRINK", /restaurant|cafe|café|thuisbezorgd|uber ?eats|deliveroo|just ?eat|mcdonald|burger king|starbucks|kfc|domino|subway|bakker|coffee|bar\b/i],
  ["TRANSPORTATION", /\bns\b|ns groep|gvb|ret\b|htm|ov-?chipkaart|translink|uber\b|bolt|flixbus|shell|bp\b|esso|total|tinq|q8|ruter|vy\b|flytoget|circle k|yx\b|parkeer|parking|swapfiets|ryanair|klm|transavia|easyjet/i],
  ["RENT_AND_UTILITIES", /huur|rent\b|vattenfall|eneco|essent|greenchoice|vitens|waterbedrijf|ziggo|kpn|odido|t-mobile|vodafone|simyo|lebara|energie|gemeente|husleie|strøm|telenor|telia|ice\.no|fjordkraft|hafslund|tibber/i],
  ["ENTERTAINMENT", /netflix|spotify|disney|videoland|hbo|youtube|apple\.com\/bill|itunes|steam|playstation|nintendo|pathe|pathé|kino|concert|ticketmaster|viagogo/i],
  ["GENERAL_MERCHANDISE", /bol\.com|amazon|coolblue|zalando|ikea|hema|action\b|mediamarkt|h&m|primark|kruidvat|etos|blokker|wehkamp|aliexpress|temu/i],
  ["MEDICAL", /apotheek|pharmacy|huisarts|tandarts|ziekenhuis|fysio|zilveren kruis|cz\b|vgz|menzis|ohra/i],
  ["LOAN_PAYMENTS", /\bdus\b|studielening|aflossing|hypotheek|mortgage|lening|klarna|afterpay/i],
  ["BANK_FEES", /kosten|bankkosten|fee\b|rente\b|abonnementskosten|pakketkosten/i],
  ["PERSONAL_CARE", /kapper|barber|sportschool|basic-?fit|fitness|sportcity|schoonheid/i],
  ["TRAVEL", /booking\.com|airbnb|hotel|hostel|expedia|trip\.com/i],
];
const TRANSFER = /eigen rekening|own account|overboeking|interne overboeking|internal transfer|top-?up|opwaardering|spaarrekening|savings|\bpocket\b|sparen|tikkie|betaalverzoek|egen konto|mellom egne|overføring mellom|sparekonto|sparing|\bexchanged (?:to|from)\b|\bspare change\b|\bround[ -]?ups?\b|\bkontoregulering\b|\b(?:to|from)\b[^,]*\b(?:pocket|portfolio|vault)\b|\b(?:to|from) (?:eur|nok|usd|gbp|dkk|sek|chf|pln|czk)\b/i;
export const TRANSFER_PG = TRANSFER.source.replace(/\\b/g, "\\y");

export function categorize(text: string, credit: boolean): { primary: string | null; transfer: boolean } {
  if (TRANSFER.test(text)) return { primary: credit ? "TRANSFER_IN" : "TRANSFER_OUT", transfer: true };
  // Money coming in is income unless it is a transfer. Spending keywords (a refund from a shop) must not turn a credit
  // into a shop category, and a payer without a salary keyword is still a deposit, not "uncategorized".
  if (credit) return { primary: "INCOME", transfer: false };
  for (const [cat, re] of RULES) if (cat !== "INCOME" && re.test(text)) return { primary: cat, transfer: false };
  return { primary: null, transfer: false };
}
