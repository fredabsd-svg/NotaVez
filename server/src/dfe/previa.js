// Linhas da prévia do cálculo (revisão, antes de emitir): só o que tem valor, em reais e percentuais escritos por extenso.
export const brl = (centavos) => `R$ ${Math.floor(centavos / 100).toString().replace(/\B(?=(\d{3})+$)/g, '.')},${String(centavos % 100).padStart(2, '0')}`;
export const pct = (v) => `${String(v ?? '0').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '').replace('.', ',')}%`;
export const linhas = (...pares) => pares.filter((p) => p && p[1] !== null && p[1] !== undefined && p[1] !== '');
// IBS e CBS destacados sem cobrança até a virada: a pessoa precisa saber que não entram no total.
export const ibsCbs = ({ vIBSUF, vIBSMun, vCBS, vBC }, soma) => [['IBS e CBS', `IBS ${brl(vIBSUF + vIBSMun)} e CBS ${brl(vCBS)}, sobre ${brl(vBC)}${soma ? '' : '. Só destaque: não entram no total nem são cobrados agora'}`]];
