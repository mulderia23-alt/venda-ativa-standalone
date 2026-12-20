// Regressão 20/12 — seleção hierárquica respeitada entre abas:
// selecionar campanha + conjunto e ir para Anúncios mostra SÓ os anúncios
// daquela campanha/conjunto (antes abria todos).
// Uso: npx tsx tests/test-hierarchy.ts
import {
  emptyHierarchy, isHierarchyEmpty, matchesHierarchy, toggleHierarchy
} from '../src/lib/hierarchy.js';

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const row = (campaignName: string, adsetName = '', adName = '', accountName = 'BM2') =>
  ({ accountName, campaignName, adsetName, adName });

const campaigns = [row('Kit A'), row('Kit B')];
const adsets = [row('Kit A', 'Conjunto 1'), row('Kit A', 'Conjunto 2'), row('Kit B', 'Conjunto 1')];
const ads = [
  row('Kit A', 'Conjunto 1', 'IMG1'), row('Kit A', 'Conjunto 1', 'IMG2'),
  row('Kit A', 'Conjunto 2', 'IMG3'), row('Kit B', 'Conjunto 1', 'IMG4')
];

// Sem seleção: tudo aparece em todos os níveis.
let sel = emptyHierarchy();
check('sem seleção, todos os anúncios aparecem', ads.every((r) => matchesHierarchy('ad', r, sel)));

// Seleciona campanha Kit A → conjuntos e anúncios só dela; campanhas todas
// (nível atual não se autofiltra, dá para trocar a seleção).
sel = toggleHierarchy(sel, 'campaign', campaigns[0], true);
check('campanha selecionada: conjuntos só dela',
  adsets.filter((r) => matchesHierarchy('adset', r, sel)).map((r) => r.adsetName).join(',') === 'Conjunto 1,Conjunto 2');
check('campanha selecionada: anúncios só dela',
  ads.filter((r) => matchesHierarchy('ad', r, sel)).map((r) => r.adName).join(',') === 'IMG1,IMG2,IMG3');
check('nível Campanhas continua mostrando todas', campaigns.every((r) => matchesHierarchy('campaign', r, sel)));

// Seleciona também o Conjunto 1 (da Kit A) → anúncios só dele, mesmo
// existindo "Conjunto 1" homônimo na Kit B.
sel = toggleHierarchy(sel, 'adset', adsets[0], true);
check('campanha+conjunto: anúncios só do conjunto selecionado',
  ads.filter((r) => matchesHierarchy('ad', r, sel)).map((r) => r.adName).join(',') === 'IMG1,IMG2');
check('nível Conjuntos continua mostrando os da campanha',
  adsets.filter((r) => matchesHierarchy('adset', r, sel)).length === 2);

// Desmarcar a campanha limpa os conjuntos dela (sem filtro preso).
sel = toggleHierarchy(sel, 'campaign', campaigns[0], false);
check('desmarcar campanha limpa seleção inteira', isHierarchyEmpty(sel));
check('após limpar, todos os anúncios voltam', ads.every((r) => matchesHierarchy('ad', r, sel)));

// Só conjunto (sem campanha marcada): anúncios só dele.
sel = toggleHierarchy(emptyHierarchy(), 'adset', adsets[2], true);
check('só conjunto Kit B/Conjunto 1: anúncio só IMG4',
  ads.filter((r) => matchesHierarchy('ad', r, sel)).map((r) => r.adName).join(',') === 'IMG4');

// Conta selecionada filtra campanhas de outra conta.
sel = toggleHierarchy(emptyHierarchy(), 'account', row('', '', '', 'BM2'), true);
check('conta selecionada filtra campanha de outra conta',
  matchesHierarchy('campaign', row('Kit A'), sel) && !matchesHierarchy('campaign', row('Kit A', '', '', 'Outra'), sel));

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} TESTE(S) FALHARAM`);
process.exit(failures === 0 ? 0 : 1);
