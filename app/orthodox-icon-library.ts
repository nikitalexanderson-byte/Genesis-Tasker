export const ICON_SUBJECTS = [
  "christ", "theotokos", "trinity", "feasts", "passion", "saints",
  "apostles", "prophets", "angels", "iconostasis", "other",
] as const;

export type IconSubject = typeof ICON_SUBJECTS[number];

export type ArchiveIcon = {
  id: number;
  title: string;
  country: string;
  subjects: IconSubject[];
  thumbnail: string;
  image: string;
  original: string;
  source: string;
  license: string;
  licenseUrl: string;
  description?: string;
  credit?: string;
  date?: string;
  artist?: string;
  keywords: string;
};

const aliases: Readonly<Record<string, readonly string[]>> = {
  александр: ["alexander", "aleksandr", "alexandros"],
  алексей: ["alexius", "alexis", "aleksei", "alexei"],
  андрей: ["andrew", "andrei", "andreas", "andrej"],
  ангел: ["angel", "archangel"],
  анна: ["anne", "anna"],
  антоний: ["anthony", "antony", "antonios"],
  апостол: ["apostle", "apostol"],
  архангел: ["archangel"],
  благовещение: ["annunciation", "annunciazione", "verkundigung"],
  богоматерь: ["theotokos", "madonna", "mother of god", "panagia", "virgin mary"],
  богородица: ["theotokos", "madonna", "mother of god", "panagia", "virgin mary", "bogoroditsa"],
  борис: ["boris"],
  варвара: ["barbara", "varvara"],
  василий: ["basil", "vasily", "vasili", "vassili"],
  великомученик: ["great martyr", "megalomartyr"],
  владимир: ["vladimir", "volodymyr"],
  воздвижение: ["exaltation", "elevation of the cross"],
  вознесение: ["ascension", "ascensione"],
  воскресение: ["resurrection", "anastasis", "harrowing of hell"],
  вседержитель: ["pantocrator", "pantokrator"],
  гавриил: ["gabriel", "gavriil"],
  георгий: ["george", "georgios", "georgi", "georgius", "yuri"],
  глеб: ["gleb", "hlib"],
  григорий: ["gregory", "gregor", "grigor"],
  давид: ["david"],
  даниил: ["daniel", "daniil"],
  деисус: ["deesis", "deisis", "deisus"],
  димитрий: ["demetrius", "demetrios", "dimitri", "dmitry"],
  евангелист: ["evangelist"],
  екатерина: ["catherine", "katherine", "katerina", "aikaterine"],
  иисус: ["jesus", "christ", "iesous"],
  илия: ["elijah", "elias", "iliya", "ilia"],
  илья: ["elijah", "elias", "iliya", "ilia"],
  иоанн: ["john", "ioannes", "johannes", "ioann", "giovanni"],
  иосиф: ["joseph", "ioseph", "iosif"],
  казанская: ["kazan", "kasansk"],
  кирилл: ["cyril", "kirill"],
  константин: ["constantine", "konstantin"],
  крещение: ["baptism", "theophany", "epiphany"],
  крест: ["cross", "crucifix"],
  ксения: ["xenia", "ksenia", "kseniya"],
  лазарь: ["lazarus", "lazar"],
  лука: ["luke", "luca", "lukas"],
  мария: ["mary", "maria"],
  марк: ["mark", "marcus"],
  матфей: ["matthew", "matthaios", "matteo", "matfej"],
  михаил: ["michael", "mikhail", "mihail"],
  младенец: ["child", "infant", "emmanuel"],
  мученик: ["martyr"],
  никита: ["niketas", "nicetas", "nikita"],
  николай: ["nicholas", "nicolas", "nikola", "nikolai", "nikolaj", "myra"],
  павел: ["paul", "pavel", "paulus"],
  пантократор: ["pantocrator", "pantokrator"],
  параскева: ["paraskeva", "paraskevi"],
  пасха: ["easter", "pascha", "resurrection", "anastasis"],
  петр: ["peter", "petr", "petros", "petrus"],
  победоносец: ["dragon", "dragon slayer", "victorious", "trophy bearer"],
  покров: ["pokrov", "intercession", "protection of the mother"],
  праведный: ["righteous", "just"],
  предтеча: ["forerunner", "baptist", "prodromos"],
  преображение: ["transfiguration", "metamorphosis"],
  преподобный: ["venerable", "monk", "monastic"],
  пророк: ["prophet"],
  распятие: ["crucifixion", "crucifix"],
  равноапостольный: ["equal to the apostles", "isapostolos"],
  рождество: ["nativity", "birth"],
  святитель: ["bishop", "hierarch", "metropolitan"],
  святой: ["saint", "st", "holy", "agios", "san"],
  святые: ["saints", "all saints"],
  серафим: ["seraphim", "serafim"],
  сергий: ["sergius", "sergei", "sergey", "sergii"],
  спас: ["savior", "saviour", "mandylion", "pantocrator"],
  сретение: ["presentation", "meeting of the lord"],
  страсти: ["passion", "crucifixion"],
  троица: ["trinity", "troitsa", "trojca"],
  умиление: ["tenderness", "eleousa"],
  успение: ["dormition", "assumption"],
  феодор: ["theodore", "theodoros", "feodor"],
  христос: ["christ", "jesus", "pantocrator", "pantokrator"],
  чудотворец: ["wonderworker", "thaumaturge"],
  эммануил: ["emmanuel", "immanuel"],
};

export function normalizeIconSearch(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ").trim();
}

export function iconMatches(search: string, query: string) {
  return query.split(" ").every(word => {
    const alternatives = aliases[word];
    return search.includes(word) || alternatives?.some(alias => (" " + search + " ").includes(" " + alias + " "));
  });
}
