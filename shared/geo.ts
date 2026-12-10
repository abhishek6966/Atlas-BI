// Offline geography lookups shared by the server (to recognise geo columns)
// and the client (to draw choropleth maps from the bundled world-atlas and
// us-atlas TopoJSON). Codes: ISO 3166-1 alpha-2 | alpha-3 | numeric | names,
// and US states as USPS | FIPS | names. Generated from i18n-iso-countries.
const COUNTRIES = `AF|AFG|004|Afghanistan|Afganistán
AL|ALB|008|Albania|Albanien|Albanie
DZ|DZA|012|Algeria|Algerien|Algérie|Argelia
AS|ASM|016|American Samoa|Amerikanisch-Samoa|Samoa américaines|Samoa Americana
AD|AND|020|Andorra|Andorre
AO|AGO|024|Angola
AI|AIA|660|Anguilla|Anguila
AQ|ATA|010|Antarctica|Antarktis|Antarctique|Antártida
AG|ATG|028|Antigua and Barbuda|Antigua und Barbuda|Antigua-et-Barbuda|Antigua y Barbuda
AR|ARG|032|Argentina|Argentinien|Argentine
AM|ARM|051|Armenia|Armenien|Arménie
AW|ABW|533|Aruba
AU|AUS|036|Australia|Australien|Australie
AT|AUT|040|Austria|Österreich|Autriche
AZ|AZE|031|Azerbaijan|Aserbaidschan|Azerbaïdjan|Azerbaiyán
BS|BHS|044|Bahamas
BH|BHR|048|Bahrain|Bahreïn|Bahrein
BD|BGD|050|Bangladesh|Bangladesch
BB|BRB|052|Barbados|Barbade
BY|BLR|112|Belarus|Biélorussie|Bielorrusia
BE|BEL|056|Belgium|Belgien|Belgique|Bélgica
BZ|BLZ|084|Belize|Belice
BJ|BEN|204|Benin|Bénin
BM|BMU|060|Bermuda|Bermudes|Bermudas
BT|BTN|064|Bhutan|Bhoutan|Bután
BO|BOL|068|Bolivia|Bolivien|Bolivie
BA|BIH|070|Bosnia and Herzegovina|Bosnien und Herzegowina|Bosnie-Herzégovine|Bosnia y Herzegovina
BW|BWA|072|Botswana
BV|BVT|074|Bouvet Island|Bouvetinsel|Île Bouvet|Isla Bouvet
BR|BRA|076|Brazil|Brasilien|Brésil|Brasil
IO|IOT|086|British Indian Ocean Territory|Britisches Territorium im Indischen Ozean|Océan Indien Britannique|Territorio Británico del Océano Índico
BN|BRN|096|Brunei Darussalam|Brunei
BG|BGR|100|Bulgaria|Bulgarien|Bulgarie
BF|BFA|854|Burkina Faso
BI|BDI|108|Burundi
KH|KHM|116|Cambodia|Kambodscha|Cambodge|Camboya
CM|CMR|120|Cameroon|Kamerun|Cameroun|Camerún
CA|CAN|124|Canada|Kanada|Canadá
CV|CPV|132|Cape Verde|Kap Verde|Cap-Vert|Cabo Verde
KY|CYM|136|Cayman Islands|Kaimaninseln|Îles Caïmans|Islas Caimán
CF|CAF|140|Central African Republic|Zentralafrikanische Republik|République Centrafricaine|República Centroafricana
TD|TCD|148|Chad|Tschad|Tchad
CL|CHL|152|Chile|Chili
CN|CHN|156|People's Republic of China|China|Chine
CX|CXR|162|Christmas Island|Weihnachtsinsel|Île Christmas|Isla de Navidad
CC|CCK|166|Cocos (Keeling) Islands|Kokosinseln|Îles Cocos|Islas Cocos (Keeling)
CO|COL|170|Colombia|Kolumbien|Colombie
KM|COM|174|Comoros|Komoren|Comores|Comoras
CG|COG|178|Republic of the Congo|Congo|Republik Kongo|République du Congo
CD|COD|180|Democratic Republic of the Congo|Congo|Kongo|République démocratique du Congo|Congo (República Democrática del)|DR Congo|DRC
CK|COK|184|Cook Islands|Cookinseln|Îles Cook|Islas Cook
CR|CRI|188|Costa Rica
CI|CIV|384|Cote d'Ivoire|Côte d'Ivoire|Ivory Coast|Elfenbeinküste|Côte-d'Ivoire|Costa de Marfil
HR|HRV|191|Croatia|Kroatien|Croatie|Croacia
CU|CUB|192|Cuba|Kuba
CY|CYP|196|Cyprus|Zypern|Chypre|Chipre
CZ|CZE|203|Czech Republic|Czechia|Tschechische Republik|République Tchèque|República Checa
DK|DNK|208|Denmark|Dänemark|Danemark|Dinamarca
DJ|DJI|262|Djibouti|Dschibuti|Yibuti
DM|DMA|212|Dominica|Dominique
DO|DOM|214|Dominican Republic|Dominikanische Republik|République Dominicaine|República Dominicana
EC|ECU|218|Ecuador|Équateur
EG|EGY|818|Egypt|Ägypten|Égypte|Egipto
SV|SLV|222|El Salvador
GQ|GNQ|226|Equatorial Guinea|Äquatorialguinea|Guinée équatoriale|Guinea Ecuatorial
ER|ERI|232|Eritrea|Érythrée
EE|EST|233|Estonia|Estland|Estonie
ET|ETH|231|Ethiopia|Äthiopien|Éthiopie|Etiopía
FK|FLK|238|Falkland Islands (Malvinas)|Falklandinseln|Îles Malouines|Islas Malvinas
FO|FRO|234|Faroe Islands|Färöer|Îles Féroé|Islas Feroe
FJ|FJI|242|Fiji|Fidschi|Fidji
FI|FIN|246|Finland|Finnland|Finlande|Finlandia
FR|FRA|250|France|Frankreich|Francia
GF|GUF|254|French Guiana|Französisch-Guayana|Guyane française|Guayana Francesa
PF|PYF|258|French Polynesia|Französisch-Polynesien|Polynésie française|Polinesia Francesa
TF|ATF|260|French Southern Territories|Französische Süd- und Antarktisgebiete|Terres australes françaises|Tierras Australes Francesas
GA|GAB|266|Gabon|Gabun|Gabón
GM|GMB|270|Republic of The Gambia|The Gambia|Gambia|Gambie
GE|GEO|268|Georgia|Georgien|Géorgie
DE|DEU|276|Germany|Deutschland|Allemagne|Alemania
GH|GHA|288|Ghana
GI|GIB|292|Gibraltar
GR|GRC|300|Greece|Griechenland|Grèce|Grecia
GL|GRL|304|Greenland|Grönland|Groenland|Groenlandia
GD|GRD|308|Grenada|Grenade|Granada
GP|GLP|312|Guadeloupe|Guadalupe
GU|GUM|316|Guam
GT|GTM|320|Guatemala
GN|GIN|324|Guinea|Guinée
GW|GNB|624|Guinea-Bissau|Guinée-Bissau|Guinea Bissau
GY|GUY|328|Guyana
HT|HTI|332|Haiti|Haïti|Haití
HM|HMD|334|Heard Island and McDonald Islands|Heard und McDonaldinseln|Îles Heard-et-MacDonald|Heard e Islas McDonald
VA|VAT|336|Holy See (Vatican City State)|Vatikanstadt|Saint-Siège (Vatican)|Santa Sede|Vatican
HN|HND|340|Honduras
HK|HKG|344|Hong Kong|Hongkong
HU|HUN|348|Hungary|Ungarn|Hongrie|Hungría
IS|ISL|352|Iceland|Island|Islande|Islandia
IN|IND|356|India|Indien|Inde
ID|IDN|360|Indonesia|Indonesien|Indonésie
IR|IRN|364|Islamic Republic of Iran|Iran|Irán
IQ|IRQ|368|Iraq|Irak
IE|IRL|372|Ireland|Irland|Irlande|Irlanda
IL|ISR|376|Israel|Israël
IT|ITA|380|Italy|Italien|Italie|Italia
JM|JAM|388|Jamaica|Jamaika|Jamaïque
JP|JPN|392|Japan|Japon|Japón
JO|JOR|400|Jordan|Jordanien|Jordanie|Jordania
KZ|KAZ|398|Kazakhstan|Kasachstan|Kazajistán
KE|KEN|404|Kenya|Kenia
KI|KIR|296|Kiribati
KP|PRK|408|North Korea|Nordkorea|Corée du Nord|República Popular Democrática de Corea
KR|KOR|410|South Korea|Korea, Republic of|Republic of Korea|Südkorea|Corée du Sud|República de Corea|Korea
KW|KWT|414|Kuwait|Koweït
KG|KGZ|417|Kyrgyzstan|Kirgisistan|Kirghizistan|Kirguistán
LA|LAO|418|Lao People's Democratic Republic|Laos|República Democrática Popular de Lao
LV|LVA|428|Latvia|Lettland|Lettonie|Letonia
LB|LBN|422|Lebanon|Libanon|Liban|Líbano
LS|LSO|426|Lesotho|Lesoto
LR|LBR|430|Liberia|Libéria
LY|LBY|434|Libya|Libyen|Libye|Libia
LI|LIE|438|Liechtenstein
LT|LTU|440|Lithuania|Litauen|Lituanie|Lituania
LU|LUX|442|Luxembourg|Luxemburg|Luxemburgo
MO|MAC|446|Macao
MG|MDG|450|Madagascar|Madagaskar
MW|MWI|454|Malawi|Malaui
MY|MYS|458|Malaysia|Malaisie|Malasia
MV|MDV|462|Maldives|Malediven|Maldivas
ML|MLI|466|Mali|Malí
MT|MLT|470|Malta|Malte
MH|MHL|584|Marshall Islands|Marshallinseln|Îles Marshall|Islas Marshall
MQ|MTQ|474|Martinique|Martinica
MR|MRT|478|Mauritania|Mauretanien|Mauritanie
MU|MUS|480|Mauritius|Maurice|Mauricio
YT|MYT|175|Mayotte
MX|MEX|484|Mexico|Mexiko|Mexique|México
FM|FSM|583|Micronesia, Federated States of|Mikronesien|Micronésie|Micronesia
MD|MDA|498|Moldova, Republic of|Moldawien|Moldavie|Moldavia|Moldova
MC|MCO|492|Monaco|Mónaco
MN|MNG|496|Mongolia|Mongolei|Mongolie
MS|MSR|500|Montserrat
MA|MAR|504|Morocco|Marokko|Maroc|Marruecos
MZ|MOZ|508|Mozambique|Mosambik
MM|MMR|104|Myanmar
NA|NAM|516|Namibia|Namibie
NR|NRU|520|Nauru
NP|NPL|524|Nepal|Népal
NL|NLD|528|Netherlands|The Netherlands|Netherlands (Kingdom of the)|Niederlande|Pays-Bas|Países Bajos|Holland
NC|NCL|540|New Caledonia|Neukaledonien|Nouvelle-Calédonie|Nueva Caledonia
NZ|NZL|554|New Zealand|Neuseeland|Nouvelle-Zélande|Nueva Zelanda
NI|NIC|558|Nicaragua
NE|NER|562|Niger|Níger
NG|NGA|566|Nigeria|Nigéria
NU|NIU|570|Niue|Niué
NF|NFK|574|Norfolk Island|Norfolkinsel|Île Norfolk|Isla Norfolk
MK|MKD|807|The Republic of North Macedonia|North Macedonia|Nordmazedonien|Macédoine du Nord|Macedonia del Norte|Macedonia
MP|MNP|580|Northern Mariana Islands|Nördliche Marianen|Îles Mariannes du Nord|Islas Marianas del Norte
NO|NOR|578|Norway|Norwegen|Norvège|Noruega
OM|OMN|512|Oman|Omán
PK|PAK|586|Pakistan|Pakistán
PW|PLW|585|Palau|Palaos
PS|PSE|275|State of Palestine|Palestine|Staat Palästina|Palestina
PA|PAN|591|Panama|Panamá
PG|PNG|598|Papua New Guinea|Papua-Neuguinea|Papouasie-Nouvelle-Guinée|Papua Nueva Guinea
PY|PRY|600|Paraguay
PE|PER|604|Peru|Pérou|Perú
PH|PHL|608|Philippines|Philippinen|Filipinas
PN|PCN|612|Pitcairn|Pitcairn Islands|Pitcairninseln|Îles Pitcairn
PL|POL|616|Poland|Polen|Pologne|Polonia
PT|PRT|620|Portugal
PR|PRI|630|Puerto Rico|Porto Rico
QA|QAT|634|Qatar|Katar|Catar
RE|REU|638|Reunion|Réunion|Reunión
RO|ROU|642|Romania|Rumänien|Roumanie|Rumanía
RU|RUS|643|Russian Federation|Russia|Russische Föderation|Russie|Rusia
RW|RWA|646|Rwanda|Ruanda
SH|SHN|654|Saint Helena|St. Helena|Sainte-Hélène|Santa Helena, Ascensión y Tristán de Acuña
KN|KNA|659|Saint Kitts and Nevis|St. Kitts und Nevis|Saint-Christophe-et-Niévès|Saint Kitts y Nevis
LC|LCA|662|Saint Lucia|St. Lucia|Sainte-Lucie|Santa Lucía
PM|SPM|666|Saint Pierre and Miquelon|Saint-Pierre und Miquelon|Saint-Pierre-et-Miquelon|San Pedro y Miquelón
VC|VCT|670|Saint Vincent and the Grenadines|St. Vincent und die Grenadinen|Saint-Vincent-et-les-Grenadines|San Vicente y las Granadinas
WS|WSM|882|Samoa
SM|SMR|674|San Marino|Saint-Marin
ST|STP|678|Sao Tome and Principe|São Tomé und Príncipe|São Tomé-et-Principe|Santo Tomé y Príncipe
SA|SAU|682|Saudi Arabia|Saudi-Arabien|Arabie Saoudite|Arabia Saudita
SN|SEN|686|Senegal|Sénégal
SC|SYC|690|Seychelles|Seychellen
SL|SLE|694|Sierra Leone|Sierra Leona
SG|SGP|702|Singapore|Singapur|Singapour
SK|SVK|703|Slovakia|Slowakei|Slovaquie|Eslovaquia
SI|SVN|705|Slovenia|Slowenien|Slovénie|Eslovenia
SB|SLB|090|Solomon Islands|Salomonen|Îles Salomon|Islas Salomón
SO|SOM|706|Somalia|Somalie
ZA|ZAF|710|South Africa|Südafrika|Afrique du Sud|Sudáfrica
GS|SGS|239|South Georgia and the South Sandwich Islands|Südgeorgien und die Südlichen Sandwichinseln|Géorgie du Sud-et-les Îles Sandwich du Sud|Georgia del Sur y las Islas Sandwich del Sur
ES|ESP|724|Spain|Spanien|Espagne|España
LK|LKA|144|Sri Lanka
SD|SDN|729|Sudan|Soudan|Sudán
SR|SUR|740|Suriname
SJ|SJM|744|Svalbard and Jan Mayen|Svalbard und Jan Mayen|Svalbard et Île Jan Mayen|Svalbard y Jan Mayen
SZ|SWZ|748|Eswatini|Royaume d'Eswatini|Esuatini|Swaziland
SE|SWE|752|Sweden|Schweden|Suède|Suecia
CH|CHE|756|Switzerland|Schweiz|Suisse|Suiza
SY|SYR|760|Syrian Arab Republic|Syrien, Arabische Republik|Syrie|República Árabe Siria|Syria
TW|TWN|158|Taiwan, Province of China|Taiwan|Taïwan|Taiwán
TJ|TJK|762|Tajikistan|Tadschikistan|Tadjikistan|Tayikistán
TZ|TZA|834|United Republic of Tanzania|Tanzania|Tansania, Vereinigte Republik|République unie de Tanzanie
TH|THA|764|Thailand|Thaïlande|Tailandia
TL|TLS|626|Timor-Leste|Osttimor
TG|TGO|768|Togo
TK|TKL|772|Tokelau
TO|TON|776|Tonga
TT|TTO|780|Trinidad and Tobago|Trinidad und Tobago|Trinité-et-Tobago|Trinidad y Tobago
TN|TUN|788|Tunisia|Tunesien|Tunisie|Túnez
TR|TUR|792|Türkiye|Turkey|Türkei|Turquie|Turquía
TM|TKM|795|Turkmenistan|Turkménistan|Turkmenistán
TC|TCA|796|Turks and Caicos Islands|Turks- und Caicosinseln|Îles Turques-et-Caïques|Islas Turcas y Caicos
TV|TUV|798|Tuvalu
UG|UGA|800|Uganda|Ouganda
UA|UKR|804|Ukraine|Ucrania
AE|ARE|784|United Arab Emirates|UAE|Vereinigte Arabische Emirate|Émirats Arabes Unis|Emiratos Árabes Unidos
GB|GBR|826|United Kingdom|UK|Great Britain|Vereinigtes Königreich|Royaume-Uni|Reino Unido|U.K.|Britain|England|Scotland|Wales|Northern Ireland
US|USA|840|United States of America|United States|USA|U.S.A.|US|U.S.|Vereinigte Staaten von Amerika|États-Unis d'Amérique|Estados Unidos|America
UM|UMI|581|United States Minor Outlying Islands|Îles mineures éloignées des États-Unis|Islas Ultramarinas Menores de los Estados Unidos
UY|URY|858|Uruguay
UZ|UZB|860|Uzbekistan|Usbekistan|Ouzbékistan|Uzbekistán
VU|VUT|548|Vanuatu
VE|VEN|862|Venezuela
VN|VNM|704|Vietnam
VG|VGB|092|Virgin Islands, British|Britische Jungferninseln|Îles vierges britanniques|Islas Vírgenes británicas
VI|VIR|850|Virgin Islands, U.S.|Amerikanische Jungferninseln|Îles vierges américaines|Islas Vírgenes de los Estados Unidos
WF|WLF|876|Wallis and Futuna|Wallis und Futuna|Wallis-et-Futuna|Wallis y Futuna
EH|ESH|732|Western Sahara|Westsahara|Sahara occidental|Sahara Occidental
YE|YEM|887|Yemen|Jemen|Yémen
ZM|ZMB|894|Zambia|Sambia|Zambie
ZW|ZWE|716|Zimbabwe|Simbabwe|Zimbabue
AX|ALA|248|Åland Islands|Aland Islands|Åland|Islas Åland
BQ|BES|535|Bonaire, Sint Eustatius and Saba|Bonaire|Bonaire, Saint-Eustache et Saba|Bonaire, San Eustaquio y Saba
CW|CUW|531|Curaçao
GG|GGY|831|Guernsey|Guernesey
IM|IMN|833|Isle of Man|Insel Man|Île de Man|Isla de Man
JE|JEY|832|Jersey
ME|MNE|499|Montenegro|Monténégro
BL|BLM|652|Saint Barthélemy|Saint-Barthélemy
MF|MAF|663|Saint Martin (French part)|Saint-Martin|Saint-Martin (partie française)|Saint Martin (francesa)
RS|SRB|688|Serbia|Serbien|Serbie
SX|SXM|534|Sint Maarten (Dutch part)|Sint Maarten|Saint-Martin (partie néerlandaise)|Sint Maarten (neerlandesa)
SS|SSD|728|South Sudan|Südsudan|Soudan du Sud|Sudán del Sur
XK|XKK|983|Kosovo`;
const STATES = `AL|01|Alabama
AK|02|Alaska
AZ|04|Arizona
AR|05|Arkansas
CA|06|California
CO|08|Colorado
CT|09|Connecticut
DE|10|Delaware
DC|11|District of Columbia|Washington DC|Washington D.C.
FL|12|Florida
GA|13|Georgia
HI|15|Hawaii
ID|16|Idaho
IL|17|Illinois
IN|18|Indiana
IA|19|Iowa
KS|20|Kansas
KY|21|Kentucky
LA|22|Louisiana
ME|23|Maine
MD|24|Maryland
MA|25|Massachusetts
MI|26|Michigan
MN|27|Minnesota
MS|28|Mississippi
MO|29|Missouri
MT|30|Montana
NE|31|Nebraska
NV|32|Nevada
NH|33|New Hampshire
NJ|34|New Jersey
NM|35|New Mexico
NY|36|New York
NC|37|North Carolina
ND|38|North Dakota
OH|39|Ohio
OK|40|Oklahoma
OR|41|Oregon
PA|42|Pennsylvania
RI|44|Rhode Island
SC|45|South Carolina
SD|46|South Dakota
TN|47|Tennessee
TX|48|Texas
UT|49|Utah
VT|50|Vermont
VA|51|Virginia
WA|53|Washington
WV|54|West Virginia
WI|55|Wisconsin
WY|56|Wyoming
PR|72|Puerto Rico`;

const norm = (s: unknown) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

type Entry = { id: string; name: string };
let countryIdx: Map<string, Entry> | null = null;
let countryCodes: Map<string, Entry> | null = null;
let stateIdx: Map<string, Entry> | null = null;
let stateCodes: Map<string, Entry> | null = null;

function build() {
  if (countryIdx) return;
  countryIdx = new Map();
  countryCodes = new Map();
  for (const line of COUNTRIES.split("\n")) {
    const [a2, a3, num, ...names] = line.split("|");
    const e = { id: num, name: names[0] };
    countryCodes.set(a2.toLowerCase(), e);
    countryCodes.set(a3.toLowerCase(), e);
    for (const n of names) countryIdx.set(norm(n), e);
  }
  stateIdx = new Map();
  stateCodes = new Map();
  for (const line of STATES.split("\n")) {
    const [abbr, fips, ...names] = line.split("|");
    const e = { id: fips, name: names[0] };
    stateCodes.set(abbr.toLowerCase(), e);
    for (const n of names) stateIdx.set(norm(n), e);
  }
}

/** ISO numeric id (world-atlas feature id) for a country name or code. */
export function resolveCountry(v: unknown): Entry | null {
  build();
  const n = norm(v);
  if (!n) return null;
  return countryIdx!.get(n) || (n.length <= 3 ? countryCodes!.get(n.replace(/ /g, "")) || null : null);
}

/** FIPS id (us-atlas feature id) for a US state name or USPS code. */
export function resolveState(v: unknown): Entry | null {
  build();
  const n = norm(v);
  if (!n) return null;
  return stateIdx!.get(n) || (n.length === 2 ? stateCodes!.get(n) || null : null);
}

export type GeoKind = "world" | "us";

/**
 * Decide whether a set of category values is a geography and which map fits.
 * Returns null unless at least 60% of the values (weighted by rows) resolve.
 */
export function geoProfile(values: { value: string; n?: number }[], fieldName = ""): { kind: GeoKind; rate: number; matched: number } | null {
  if (values.length < 3) return null;
  let total = 0;
  let c = 0;
  let s = 0;
  let sFull = 0;
  let cm = 0;
  let sm = 0;
  for (const { value, n = 1 } of values) {
    total += n;
    const isC = !!resolveCountry(value);
    const st = resolveState(value);
    if (isC) (c += n), cm++;
    if (st) {
      s += n;
      sm++;
      if (norm(value).length > 2) sFull += n;
    }
  }
  if (!total) return null;
  const hintState = /state|province|us_?state|region_code/i.test(fieldName) && !/country/i.test(fieldName);
  const useUs = s / total >= 0.6 && (hintState || sFull > c || s > c * 1.2);
  const rate = useUs ? s / total : c / total;
  const matched = useUs ? sm : cm;
  if (rate < 0.6 || matched < 3) return null;
  return { kind: useUs ? "us" : "world", rate, matched };
}
