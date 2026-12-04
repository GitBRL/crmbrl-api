import { DadosInvalidosException } from '../comum/erros/excecoes';
import {
  alteracoesDaConfiguracao,
  chaveDoTitulo,
  lerPacote,
  resumirValor,
} from './pacote-sdr';

const criterioValido = {
  chave: 'curso',
  rotulo: 'Curso',
  instrucao: 'Descubra o curso de interesse do lead.',
  tipo: 'TEXTO',
  peso: 10,
  obrigatorio: false,
  ordem: 1,
};

async function campos(corpo: unknown): Promise<string[]> {
  try {
    await lerPacote(corpo);
  } catch (e) {
    expect(e).toBeInstanceOf(DadosInvalidosException);
    return (
      (e as DadosInvalidosException).detalhes?.campos as { campo: string }[]
    ).map((c) => c.campo);
  }
  throw new Error('devia recusar');
}

describe('pacote do SDR (R31.28)', () => {
  it('R31.28 — resumirValor corta textos longos e compacta objetos', () => {
    expect(resumirValor('curto')).toBe('curto');
    expect(resumirValor(null)).toBe('—');
    expect(resumirValor({ a: 1 })).toBe('{"a":1}');
    const longo = resumirValor('x'.repeat(300));
    expect(longo.length).toBeLessThan(120);
    expect(longo).toContain('(300 caracteres)');
  });

  it('R31.28 — alteracoesDaConfiguracao lista só o que mudou', () => {
    const lista = alteracoesDaConfiguracao(
      { nomeAssistente: 'Bia', tom: 'x', followUp: { ativo: false } },
      { nomeAssistente: 'Bee', tom: 'x', followUp: { ativo: true } },
    );
    expect(lista.map((a) => a.campo)).toEqual(['nomeAssistente', 'followUp']);
    expect(lista[0]).toEqual({
      campo: 'nomeAssistente',
      antes: 'Bia',
      depois: 'Bee',
    });
  });

  it('R31.28 — título sem diferença de maiúsculas e espaços', () => {
    expect(chaveDoTitulo('  Preços   do Curso ')).toBe('preços do curso');
  });

  it('R31.28 — lerPacote aceita um subconjunto e avisa do que ignora', async () => {
    const { pacote, avisos } = await lerPacote({
      versao: '1',
      configuracao: { nomeAssistente: 'Bee', inventado: 1 },
      criterios: [{ ...criterioValido, extra: true }],
      outro: [],
    });
    expect(pacote.configuracao.nomeAssistente).toBe('Bee');
    expect(pacote.criterios).toHaveLength(1);
    expect(avisos.join('|')).toContain('configuracao.inventado');
    expect(avisos.join('|')).toContain('criterios[0].extra');
    expect(avisos.join('|')).toContain('"outro"');
  });

  it('R31.28 — erros dizem onde estão', async () => {
    const achados = await campos({
      configuracao: { notaMinimaQualificado: 500 },
      artigos: [
        { titulo: 'A', conteudo: 'conteúdo do artigo' },
        { titulo: 'a' },
      ],
      criterios: [criterioValido, { ...criterioValido, chave: 'b', peso: 0 }],
    });
    expect(achados).toEqual(
      expect.arrayContaining([
        'configuracao.notaMinimaQualificado',
        'artigos[1].conteudo',
        'artigos[1].titulo',
        'criterios[1].peso',
      ]),
    );
  });

  it('R31.28 — chaves e listas repetidas ou cruzadas são recusadas', async () => {
    const achados = await campos({
      criterios: [criterioValido, { ...criterioValido, chave: 'Curso' }],
      criteriosDoModeloParaInativar: ['curso'],
      artigos: [{ titulo: 'Preços', conteudo: 'texto do artigo' }],
      artigosParaInativar: ['preços', 7],
    });
    expect(achados).toEqual(
      expect.arrayContaining([
        'criterios[1].chave',
        'criteriosDoModeloParaInativar[0]',
        'artigosParaInativar[0]',
        'artigosParaInativar[1]',
      ]),
    );
  });

  it('R31.28 — corpo que não é objeto é 400', async () => {
    expect(await campos([])).toEqual(['pacote']);
  });
});
