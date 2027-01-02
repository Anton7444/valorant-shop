import type { ShopLanguage } from '../context/LanguageContext';

// Tencent PC records may only include a localized name. Keep the small public
// valorant-api.com/v1/{agents,maps} index usable before the language cache loads.
type Asset = { uuid: string; role: string; names: Record<ShopLanguage, string> };

function key(name: string) {
  return name.replace(/\s+/g, '').toLowerCase();
}

function catalog(rows: string[][]) {
  const index = new Map<string, Asset>();
  for (const [uuid, cn, tw, en, role = ''] of rows) {
    const asset = { uuid, role, names: { 'zh-CN': cn, 'zh-TW': tw, 'en-US': en } };
    for (const name of [uuid, cn, tw, en]) index.set(key(name), asset);
  }
  const find = (name: string, uuid?: string | null) => index.get(key(uuid ?? '')) ?? index.get(key(name));
  return Object.assign(find, { all: [...new Set(index.values())] });
}

export const matchAgent = catalog([
  ['41fb69c1-4189-7b37-f117-bcaf1e96f1bf', '星礈', '亞星卓', 'Astra', 'Controller'],
  ['5f8d3a7f-467b-97f3-062c-13acf203c006', '铁臂', '叛奇', 'Breach', 'Initiator'],
  ['9f0d8ba9-4140-b941-57d3-a7ad57c6b417', '炼狱', '布史東', 'Brimstone', 'Controller'],
  ['22697a3d-45bf-8dd7-4fec-84a9e28c69d7', '尚勃勒', '錢博爾', 'Chamber', 'Sentinel'],
  ['1dbf2edd-4729-0984-3115-daa5eed44993', '暮蝶', '珂樂芙', 'Clove', 'Controller'],
  ['117ed9e3-49f3-6512-3ccf-0cada7e3823b', '零', '瑟符', 'Cypher', 'Sentinel'],
  ['cc8b64c8-4b25-4ff9-6e7f-37b4da43d235', '钢锁', '蒂羅', 'Deadlock', 'Sentinel'],
  ['dade69b4-4f5a-8528-247b-219e5a1facd6', '黑梦', '菲德', 'Fade', 'Initiator'],
  ['e370fa57-4757-3604-3648-499e1f642d3f', '盖可', '蓋克', 'Gekko', 'Initiator'],
  ['95b78ed7-4637-86d9-7e41-71ba8c293152', '海神', '哈泊', 'Harbor', 'Controller'],
  ['ddd5a15c-4fbe-42fa-3789-11a55ca5ee04', '遐思', '靜', 'Hush', 'Duelist'],
  ['0e38b510-41a8-5780-5e8f-568b2a4f2d6c', '壹决', '離索', 'Iso', 'Duelist'],
  ['add6443a-41bd-e414-f6ad-e58d267f4e95', '捷风', '婕提', 'Jett', 'Duelist'],
  ['601dbbe7-43ce-be57-2a40-4abd24953621', 'K/O', 'KAY/O', 'KAY/O', 'Initiator'],
  ['1e58de9c-4950-5125-93e9-a0aee9f98746', '奇乐', '愷宙', 'Killjoy', 'Sentinel'],
  ['7c8a4701-4de6-9355-b254-e09bc2a34b72', '迷核', '米克什', 'Miks', 'Controller'],
  ['bb2a4828-46eb-8cd1-e765-15848195d751', '霓虹', '妮虹', 'Neon', 'Duelist'],
  ['8e253930-4c05-31dd-1b6c-968525494517', '幽影', '歐門', 'Omen', 'Controller'],
  ['eb93336a-449b-9c1b-0a54-a891f7921d69', '不死鸟', '菲尼克斯', 'Phoenix', 'Duelist'],
  ['f94c3b30-42be-e959-889c-5aa313dba261', '雷兹', '芮茲', 'Raze', 'Duelist'],
  ['a3bfb853-43b2-7238-a4f1-ad90e9e46bcc', '芮娜', '蕾娜', 'Reyna', 'Duelist'],
  ['569fdd95-4d10-43ab-ca70-79becc718b46', '贤者', '聖祈', 'Sage', 'Sentinel'],
  ['6f2a04ca-43e0-be17-7f36-b3908627744d', '斯凯', '絲凱', 'Skye', 'Initiator'],
  ['320b2a48-4d9b-a075-30f1-1f93a9b638fa', '猎枭', '蘇法', 'Sova', 'Initiator'],
  ['b444168c-4e35-8076-db47-ef9bf368f384', '钛狐', '戴侯', 'Tejo', 'Initiator'],
  ['92eeef5d-43b5-1d4a-8d03-b3927a09034b', '禁灭', '維托', 'Veto', 'Sentinel'],
  ['707eab51-4836-f488-046a-cda6bf494859', '蝰蛇', '薇蝮', 'Viper', 'Controller'],
  ['efba5359-4016-a1e5-7626-b1ae76895940', '维斯', '薇絲', 'Vyse', 'Sentinel'],
  ['df1cb487-4902-002e-5c17-d28e83e78588', '幻棱', '維蕾', 'Waylay', 'Duelist'],
  ['7f94d92c-4234-0a36-9646-3a87eb8b5c89', '夜露', '夜戮', 'Yoru', 'Duelist'],
]);

export const matchMap = catalog([
  ['224b0a95-48b9-f703-1bd8-67aca101a61f', '幽邃地窟', '深窟幽境', 'Abyss'],
  ['7eaecc1b-4337-bbf6-6ab9-04b8f06b3319', '亚海悬城', '義境空島', 'Ascent'],
  ['1f10dab3-4294-3827-fa35-c2aa00213cf3', '基础训练', '基礎訓練', 'Basic Training'],
  ['2c9d57ec-4431-9c5e-2939-8f9ef6dd5cba', '源工重镇', '劫境之地', 'Bind'],
  ['2fb9a4fd-47b8-4e7d-a969-74b4046ebd53', '微风岛屿', '熱帶樂園', 'Breeze'],
  ['1c18ab1f-420d-0d8b-71d0-77ad3c439115', '盐海矿镇', '晶蝕之地', 'Corrode'],
  ['690b3ed2-4dff-945b-8223-6da834e30d24', '商街', '鐵蹄特區', 'District'],
  ['2c09d728-42d5-30d8-43dc-96a05cc7ee9d', '渔市', '浮木港灣', 'Drift'],
  ['b529448b-4d60-346e-e89e-00a4c527a405', '裂变峡谷', '天漠之峽', 'Fracture'],
  ['dd3a1cd9-41b1-50ea-3bd6-a7bb3c5978bd', '异变轮战', '大亂鬥', 'Gauntlet'],
  ['d6336a5a-428f-c591-98db-c8a291159134', '乱次元', '詭滅之地', 'Glitch'],
  ['2bee0dc9-4ffe-519b-1cbd-7fbe763a6047', '隐世修所', '遺落境地', 'Haven'],
  ['e2ad5c54-4114-a870-9641-8ea21279579a', '森寒冬港', '極地寒港', 'Icebox'],
  ['12452a9d-48c3-0b02-e7eb-0381c3520404', '古城', '阿拉伯堡壘', 'Kasbah'],
  ['2fe4ed3a-450a-948b-6d6b-e89a78e680a9', '莲华古城', '蓮華古城', 'Lotus'],
  ['fd267378-4d1d-484f-ff52-77821ed10dc2', '深海明珠', '深海遺珠', 'Pearl'],
  ['de28aa9b-4cbe-1003-320e-6cb3ec309557', '小镇', '義式廣場', 'Piazza'],
  ['a9009649-421f-d5d5-f80c-0cbe02c125bb', '斗牛 1', '火線交鋒A', 'Skirmish A'],
  ['a38a3f9a-4042-844c-8970-a3ac2f7ce93d', '斗牛 2', '火線交鋒B', 'Skirmish B'],
  ['a264de0f-4a04-9c78-c97a-a6b192ce6e86', '斗牛 3', '火線交鋒C', 'Skirmish C'],
  ['1c7555fc-4bc6-3b98-9674-789d47ef6c50', '斗牛 4', '火線交鋒D', 'Skirmish D'],
  ['4490f1d6-4818-bf5f-9b3a-9c9a8dbb52ed', '斗牛 5', '火線交鋒E', 'Skirmish E'],
  ['d960549e-485c-e861-8d71-aa9d1aed12a2', '霓虹町', '雙塔迷城', 'Split'],
  ['756da597-416b-c0f2-f47b-afbdf28670bc', '天枢云阙', '頂峰亭閣', 'Summit'],
  ['92584fbe-486a-b1b2-9faa-39b0f486b498', '日落之城', '日落之城', 'Sunset'],
  ['ee613ee9-28b7-4beb-9666-08db13bb2244', '靶场', '訓練場', 'The Range'],
  ['5914d1e0-40c4-cfdd-6b88-eba06347686c', '靶场', '訓練場', 'The Range'],
]);

// Maps only the mobile game has. There is no scenery art for them, just Tencent's top-down map.
const MOBILE_MAPS: Record<string, { tw: string; id: number }> = {
  '古寨': { tw: '古寨', id: 113 },
  '沙镇': { tw: '沙鎮', id: 114 },
};

export function mobileMap(name: string, locale: ShopLanguage) {
  const map = MOBILE_MAPS[name.trim()];
  return map && {
    name: locale === 'zh-TW' ? map.tw : name.trim(),
    image: `https://game.gtimg.cn/images/codev/codevzlk2/minimap/${map.id}.png`,
  };
}
