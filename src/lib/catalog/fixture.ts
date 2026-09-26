import type { MenuItem, MenuSnapshot } from "@/types/ordering";

type SourceItem = readonly [
  sourceId: string,
  name: string,
  priceRupiah: number,
  available: boolean,
  description?: string,
  stockLabel?: string,
];

interface SourceGroup {
  id: string;
  section: string;
  category: string;
  items: readonly SourceItem[];
}

export const nostroMenuGroups: readonly SourceGroup[] = [
  {
    id: "foods-pasta", section: "Foods", category: "Pasta", items: [
      ["142", "Fettucini Alfredo with Chicken", 45000, true, "Fettuccine dengan saus krim, bawang bombay, keju parmesan, dengan ayam panggang.", "Limited stock"],
      ["2", "Fettucini Alfredo with Smoked Beef", 50000, true, "Fettuccine dengan saus krim, bawang bombay, keju parmesan, dengan daging saai asap (smoked beef).", "Limited stock"],
      ["3", "Fettucini Carbonara with Grilled Chicken", 45000, true],
      ["4", "Spaghetti Agio Olio with Grilled Chicken", 40000, true, "Spaghetti dengan minyak zaitun, bawang putih, bawang bombsy, serpihan cabai dengan keju parmesan, dengan grilled chicken,", "Limited stock"],
      ["5", "Spaghetti Agio Olio with Salmon", 75000, false, "Spaghetti with olive oil, garlic, onions, chili flakes with parmesan cheese, with grilled salmon."],
      ["6", "Spaghetti Agio Olio with Smoked Beef", 48000, false, "Spaghetti with olive oil, garlic, onions, chili flakes with parmesan cheese, with smoked beef"],
      ["7", "Spaghetti Agio Olio with Tuna", 45000, false, "Spaghetti dengan minyak zaitun, bawang putih, bawang bombay, serpihan cabai dengan keju parmesan, dengan tuna."],
    ],
  },
  {
    id: "foods-rice", section: "Foods", category: "Rice", items: [
      ["8", "Chicken with Balckpaper Sauce", 30000, true],
      ["210", "Chicken Mentai", 30000, true],
      ["10", "Chicken Mushroom Sauce", 30000, true, "Ayam goreng krispi dengan saus jamur krim yang disajikan dengan nasi putih."],
      ["11", "Chicken Sambal Matah", 30000, true, "Ayam potong krispi dengan sambal matah disajikan dengan nasi putih."],
      ["172", "Rice", 5000, true],
      ["206", "Traditional Chicken Fried Rice", 28000, true],
      ["207", "Chicken Curry Fried Rice", 28000, false, "Chicken fried rice with curry sauce."],
      ["9", "Chicken with Curry Sauce", 30000, false, "Ayam marinasi dengan saus kari Jepang disajikan dengan nasi putih."],
      ["211", "Dory Sambal Matah", 32000, false, "Dory fish on sesame rice, comes with samba matah."],
      ["212", "Dory Mentai", 35000, false, "Dory fish covered with mentai sauce on sesame rice, comes with coleslaw."],
      ["225", "Dory Rice Sambal Matah w/ Egg", 38000, false],
      ["213", "Salmon with Butter Rice", 70000, false],
      ["222", "Salmon Mentai", 45000, false],
    ],
  },
  {
    id: "foods-salad", section: "Foods", category: "Salad", items: [
      ["12", "Caesar Salad with Grilled Chicken", 35000, true, "Selada segar (head lettuce), tomat ceri, keju parmesan, dan saus caesar disajikan dengan ayam panggang."],
      ["13", "Caesar Salad with Smoked Beef", 45000, true, "Selada segar (head lettuce), tomat ceri, keju parmesan, dan saus caesar disajikan dengan daging sapi asap (smoked beef)."],
      ["14", "Nostro Salmon Salad", 50000, true, "Grilled salmon dengan selada kepala segar (head lettuce) dan/atau selada romaine, kol merah muda, irisan wortel, jagung, tomat ceri disajikan dengan pilihan dressing: roasted sesame, thousand islands, atau caesar dressing."],
    ],
  },
  { id: "foods-easy-bites", section: "Foods", category: "Easy Bites", items: [["173", "Dimsum Mentai", 40000, false]] },
  {
    id: "pastries-pastry", section: "Pastries & Cakes", category: "Pastry", items: [
      ["309", "Almond Chocolate Croissant", 34000, true],
      ["18", "Almond Croissant", 32000, true, "Catatan: Bentuk bisa beda", "Limited stock"],
      ["22", "Beef Quiche", 30000, true, undefined, "Limited stock"],
      ["197", "Bomboloni - Nutella", 15000, true], ["198", "Bomboloni - Strawberry", 15000, true],
      ["25", "Canele", 10000, true, "Terigu, susu, kuning telur, butter, vanilla, gula"],
      ["195", "Cheese Quiche", 30000, true, undefined, "Limited stock"], ["328", "Chicken Curry Pfuff", 26000, true],
      ["298", "Chocolate Brioche", 28000, true, undefined, "Limited stock"], ["299", "Chocolate Bun", 15000, true, undefined, "Limited stock"],
      ["226", "Suisse Almond", 26000, true, undefined, "Limited stock"], ["191", "Suisse Cheese", 26000, true, undefined, "Limited stock"],
      ["190", "Suisse Chocolate", 26000, true, undefined, "Limited stock"], ["24", "Butter Croissant", 23000, false],
      ["315", "Pie Almond - Nutela", 28000, false], ["308", "Pistachio croisaant", 38000, false], ["305", "Suisse Nutela", 30000, false],
    ],
  },
  { id: "pastries-cake", section: "Pastries & Cakes", category: "Cake", items: [["184", "Carrot Cake", 35000, true, undefined, "Limited stock"], ["39", "Chocolate Cake", 35000, true, undefined, "Limited stock"], ["188", "Nutella Cake", 35000, true]] },
  {
    id: "cold-tea", section: "Cold Drinks", category: "Tea", items: [
      ["182", "Camomile Reguler", 20000, true], ["179", "Green Tea with Jasmine Large", 30000, true],
      ["122", "English Breakfast Large", 25000, true], ["177", "Green Tea with Jasmine Reguler", 25000, true],
      ["123", "Peppermint Large", 25000, true], ["181", "Camomile Large", 25000, true],
      ["105", "Black Tea Reguler", 20000, true], ["102", "Black Tea Large", 25000, true],
      ["106", "English Breakfast Regular", 20000, true], ["107", "Lemon Tea Reguler", 28000, true],
      ["103", "Lemon Tea Large", 32000, true], ["108", "Lychee Tea Reguler", 28000, true],
      ["104", "Lychee Tea Large", 32000, true], ["1", "Peppermint Regular", 20000, true],
    ],
  },
  { id: "cold-classic", section: "Cold Drinks", category: "Classic", items: [["69", "Ice Americano", 30000, true], ["70", "Ice Cafe Latte Large", 40000, true], ["71", "Ice Cafe Latte Reguler", 35000, true]] },
  { id: "cold-specialties", section: "Cold Drinks", category: "Specialties", items: [["205", "Kopi Susu Gula Aren", 20000, true], ["193", "Caramel Machiato Regular", 35000, true], ["72", "Caramel Machiato Large", 40000, true], ["75", "Green Tea Coffee Reguler", 35000, true], ["73", "Green Tea Coffee Large", 40000, true]] },
  { id: "cold-ice-blended", section: "Cold Drinks", category: "Ice Blended", items: [["83", "Chocolate Reguler", 30000, true], ["76", "Chocolate Large", 35000, true], ["84", "Crème Brulee Reguler", 30000, true], ["77", "Crème Brulee Large", 35000, true], ["85", "Green Tea Reguler", 30000, true], ["78", "Green Tea Large", 35000, true], ["86", "Mocha Reguler", 30000, true], ["79", "Mocha Large", 35000, true], ["87", "Nutella Reguler", 40000, true], ["80", "Nutella Large", 45000, true], ["88", "Red Velvet Reguler", 30000, true], ["81", "Red Velvet Large", 35000, true], ["89", "Vanilla Reguler", 30000, true], ["82", "Vanilla Large", 35000, true]] },
  { id: "cold-non-coffee", section: "Cold Drinks", category: "Non Coffee", items: [["94", "Green Tea Reguler", 35000, true], ["91", "Green Tea Large", 40000, true], ["95", "Hazelnut Chocolate Reguler", 35000, true], ["92", "Hazelnut Chocolate Large", 40000, true], ["93", "Iced Caramel Chocolate Reguler", 35000, true], ["90", "Iced Caramel Chocolate Large", 40000, true]] },
  { id: "cold-milkshake", section: "Cold Drinks", category: "Milkshake", items: [["99", "Milkshake Chocolate Reguler", 35000, true], ["96", "Milkshake Chocolate Large", 40000, true], ["100", "Milkshake Strawberry Reguler", 35000, true], ["97", "Milkshake Strawberry Large", 40000, true], ["101", "Milkshake Vanilla Reguler", 35000, true], ["98", "Milkshake Vanilla Large", 40000, true]] },
  { id: "cold-additional", section: "Cold Drinks", category: "Additional", items: [["170", "Additional Syrup", 10000, true], ["171", "Additional Shot (Espresso)", 10000, true]] },
  { id: "hot-classic", section: "Hot Drinks", category: "Classic", items: [["43", "Hot Americano", 25000, true], ["51", "Hot Espresso Reguler", 20000, true], ["47", "Hot Espresso Large", 25000, true], ["48", "Hot Cafe Latte Reguler", 30000, true], ["44", "Hot Cafe Latte Large", 35000, true], ["49", "Hot Cafe Mocha Reguler", 30000, true], ["45", "Hot Cafe Mocha Large", 35000, true], ["50", "Hot Cappucinno Reguler", 30000, true], ["46", "Hot Cappucinno Large", 35000, true]] },
  { id: "hot-specialties", section: "Hot Drinks", category: "Specialties", items: [["136", "Caramel Machiato Regular", 30000, true], ["55", "Caramel Machiato Large", 35000, true], ["53", "Crème Brulee Reguler", 30000, true], ["56", "Crème Brulee Large", 35000, true], ["54", "Green Tea Coffee Reguler", 30000, true], ["57", "Green Tea Coffee Large", 35000, true]] },
  { id: "hot-non-coffee", section: "Hot Drinks", category: "Non Coffee", items: [["111", "Hot chocolate Reguler", 30000, true], ["112", "Hot chocolate Large", 35000, true], ["58", "Hot Caramel Chocolate Reguler", 30000, true], ["62", "Hot Caramel Chocolate Large", 35000, true], ["59", "Hot Green Tea Reguler", 30000, true], ["63", "Hot Green Tea Large", 35000, true], ["60", "Hot Hazelnut Chocolate Reguler", 30000, true], ["64", "Hot Hazelnut Chocolate Large", 35000, true], ["61", "Hot Red Velvet Reguler", 30000, true], ["65", "Hot Red Velvet Large", 35000, true]] },
  { id: "hot-tea", section: "Hot Drinks", category: "Tea", items: [["178", "Green Tea with Jasmine", 20000, true], ["180", "Camomile", 20000, true], ["66", "Black Tea", 15000, true], ["67", "English Breakfast", 20000, true], ["68", "Peppermint", 20000, true]] },
  { id: "other-drink", section: "Other Drink", category: "Other Drink", items: [["109", "Mineral Water", 5000, false]] },
] as const;

const officialPhotoBySourceId: Record<string, string> = {
  "142": "71703c78e8be39e2", "4": "b53e2d9f4388347d", "6": "a6ec5189781cc1f2", "7": "b4852116598231a6",
  "11": "c378c1baf9797959", "12": "29dc0d5481f825ca", "13": "613c767e9eee61f1", "14": "18e7832ea7a01430",
  "18": "60441f3ff83460c7", "25": "097d8be1d94288da", "24": "9b9ce490a429316e", "39": "5d1153666963a41b",
  "177": "8a08177edc9394a1", "122": "b7d0cc2b5cd28f30", "179": "595c92d217e54a26", "182": "64d10946f713ede0",
  "123": "b933bdcc964e528a", "181": "d55ebbfffbb51f67", "1": "b0a4dc1d169517e0", "71": "56dd95cdf40e6d17",
  "70": "82abd364bccf4032", "72": "49b1ae5d2c984586", "78": "fc8edd0ff31eb794", "85": "ad18d2ae853efb05",
  "88": "b71c2e1c5a42f9aa", "81": "cad7cd9f15fd5c82", "97": "327a78cecaca7a58", "100": "a5fee7909792c6be",
  "48": "c6d6f8ca69ddd703", "44": "5c3558a2574657ea", "46": "732226b1edb0a371", "50": "0cb31c336ef3fe17",
};

const generatedPhotoBySourceId: Record<string, string> = {
  "142": "fettucini-alfredo-chicken",
  "2": "fettucini-alfredo-smoked-beef",
  "3": "fettucini-carbonara-chicken",
  "4": "spaghetti-agio-olio-chicken",
  "8": "chicken-blackpaper",
  "210": "chicken-mentai",
  "10": "chicken-mushroom",
  "11": "chicken-sambal-matah",
  "12": "caesar-salad-chicken",
  "14": "nostro-salmon-salad",
  "173": "dimsum-mentai",
  "309": "almond-chocolate-croissant",
  "22": "beef-quiche",
  "39": "chocolate-cake",
  "205": "kopi-susu-gula-aren",
};

const animatedPhotoBySourceId: Record<string, string> = {
  "142": "fettucini-alfredo-chicken",
  "2": "fettucini-alfredo-smoked-beef",
  "11": "chicken-sambal-matah",
  "309": "almond-chocolate-croissant",
  "205": "kopi-susu-gula-aren",
};

/** Nostro's own dish photos by source id, as public paths. */
export const officialMenuPhotos: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(officialPhotoBySourceId).map(([sourceId, asset]) => [sourceId, `/nostro/menu/official/${asset}.webp`]),
);

function imageFor(sourceId: string, section: string) {
  const generatedAsset = generatedPhotoBySourceId[sourceId];
  if (generatedAsset) return {
    imageSrc: `/nostro/menu/generated/${generatedAsset}.png`,
    animatedImageSrc: animatedPhotoBySourceId[sourceId] ? `/nostro/menu/animated/${animatedPhotoBySourceId[sourceId]}.gif` : undefined,
    imageSource: "GENERATED" as const,
    hasDishPhoto: true,
  };
  const officialAsset = officialPhotoBySourceId[sourceId];
  if (officialAsset) return { imageSrc: officialMenuPhotos[sourceId], imageSource: "MERCHANT" as const, hasDishPhoto: true };
  const generated = section === "Foods" ? "savory-menu" : section === "Pastries & Cakes" ? "pastry-menu" : section === "Hot Drinks" ? "hot-drinks-menu" : "cold-drinks-menu";
  return { imageSrc: `/nostro/generated/${generated}.png`, imageSource: "GENERATED" as const, hasDishPhoto: false };
}

const animationVariants: MenuItem["animationVariant"][] = ["drift", "lift", "glow"];
const artworkTones: MenuItem["artworkTone"][] = ["terracotta", "gold", "sage", "plum"];

const menuItems: MenuItem[] = nostroMenuGroups.flatMap((group, groupIndex) =>
  group.items.map(([sourceId, name, priceRupiah, available, description, stockLabel], itemIndex) => ({
    id: `esb_nstro_tebet_${sourceId}`,
    tenantId: "tenant_nostro_cafe",
    categoryId: group.id,
    section: group.section,
    name,
    description,
    priceRupiah,
    artworkTone: artworkTones[groupIndex % artworkTones.length],
    ...imageFor(sourceId, group.section),
    imageAlt: `${name} menu photo`,
    animationVariant: animationVariants[(groupIndex + itemIndex) % animationVariants.length],
    available,
    stockLabel,
    modifierGroups: [],
  })),
);

export const nostroFixtureMenu: MenuSnapshot = {
  id: "menu_fixture_nostro_tebet_2026_09_22",
  tenantId: "tenant_nostro_cafe",
  source: "FIXTURE",
  categories: [
    { id: "all", name: "All" },
    ...nostroMenuGroups.map((group) => ({
      id: group.id,
      name: group.section === "Foods" || group.section === "Pastries & Cakes" ? group.category : `${group.section.replace(" Drinks", "")} · ${group.category}`,
      section: group.section,
    })),
  ],
  menuItems,
  // Demo configuration. Servana Studio will own featured dishes and pairings per store.
  featuredMenuItemIds: ["142", "11", "205", "309", "2"].map((sourceId) => `esb_nstro_tebet_${sourceId}`),
  pairingRules: [
    { whenSection: "Foods", suggestSections: ["Cold Drinks", "Hot Drinks"] },
    { whenSection: "Cold Drinks", suggestSections: ["Pastries & Cakes"] },
    { whenSection: "Hot Drinks", suggestSections: ["Pastries & Cakes"] },
    { whenSection: "Pastries & Cakes", suggestSections: ["Hot Drinks", "Cold Drinks"] },
  ],
};

export function getMenuForTenant(tenantId: string): MenuSnapshot | null {
  return nostroFixtureMenu.tenantId === tenantId ? nostroFixtureMenu : null;
}

export function getMenuItem(menuItemId: string) {
  return nostroFixtureMenu.menuItems.find((menuItem) => menuItem.id === menuItemId) ?? null;
}
