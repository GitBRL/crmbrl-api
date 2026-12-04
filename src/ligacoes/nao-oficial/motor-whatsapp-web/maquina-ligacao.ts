import type { EventoLigacoesWa, FimLigacoesWa } from '../contrato-ligacoes-wa';
import type { FotoDeChamada } from './whatsapp-web';

/**
 * Máquina de estados de UMA ligação no motor do WhatsApp Web (G14, R13.31): recebe as fotos da
 * chamada vistas na página e devolve os eventos do contrato (`ligacao.*`). Pura (sem CDP nem
 * relógio próprio), para os testes.
 */

export type Direcao = 'RECEBIDA' | 'FEITA';

export type EstadoDaLigacao =
  | 'tocando' // recebida tocando no CRM
  | 'chamando' // feita: pedido enviado, ainda não toca no cliente
  | 'tocando_no_cliente'
  | 'em_andamento'
  | 'no_celular' // recebida atendida no celular do número
  | 'encerrada';

export type AcaoDoCrm = '' | 'atender' | 'recusar' | 'desligar';

/** Feita parada em "Calling" por mais que isto já está tocando no cliente (o WhatsApp nem sempre manda o preaccept). */
export const CHAMANDO_VIRA_TOCANDO_MS = 2000;

export interface OpcoesDaMaquina {
  idChamada: string;
  numeroId: string;
  direcao: Direcao;
  telefone: string;
  ligacaoId?: string;
  agora: number;
}

type EventoSemNumero = Omit<EventoLigacoesWa, 'numeroId'>;

export class MaquinaDaLigacao {
  readonly idChamada: string;
  readonly numeroId: string;
  readonly direcao: Direcao;
  readonly telefone: string;
  ligacaoId: string | undefined;
  /** Id da chamada no WhatsApp Web (nas feitas, descoberto depois do pedido). */
  idNaPagina: string | null = null;
  estado: EstadoDaLigacao;
  atendidaEm: number | null = null;
  porNos: AcaoDoCrm = '';
  clienteMudo = false;
  private readonly criadaEm: number;
  private houveFalha = false;

  constructor(o: OpcoesDaMaquina) {
    this.idChamada = o.idChamada;
    this.numeroId = o.numeroId;
    this.direcao = o.direcao;
    this.telefone = o.telefone;
    this.ligacaoId = o.ligacaoId;
    this.estado = o.direcao === 'RECEBIDA' ? 'tocando' : 'chamando';
    this.criadaEm = o.agora;
  }

  get ativa(): boolean {
    return this.estado !== 'encerrada';
  }

  /** O estado mandado no WebSocket de áudio. */
  get estadoDoAudio(): 'aguardando' | 'em_andamento' | 'encerrada' {
    if (this.estado === 'encerrada') return 'encerrada';
    return this.estado === 'em_andamento' ? 'em_andamento' : 'aguardando';
  }

  /** Evento inicial da recebida. */
  eventoRecebida(nome: string | null, ocorridaEm: string): EventoLigacoesWa {
    return this.evento('ligacao.recebida', {
      telefone: this.telefone,
      ...(nome ? { nome } : {}),
      ocorridaEm,
    });
  }

  /** Aplica uma foto da página; devolve os eventos novos, na ordem. */
  aplicar(foto: FotoDeChamada, agora: number): EventoLigacoesWa[] {
    if (this.estado === 'encerrada') return [];
    const eventos: EventoLigacoesWa[] = [];
    this.clienteMudo = foto.clienteMudo;
    if (foto.falha && !this.houveFalha && this.estado === 'em_andamento') {
      this.houveFalha = true;
      eventos.push(this.evento('ligacao.falha_midia', { erro: foto.falha }));
    }
    if (foto.fim) {
      eventos.push(...this.encerrar(agora, foto));
      return eventos;
    }
    const f = foto.fase;
    if (this.direcao === 'FEITA') {
      if (
        this.estado === 'chamando' &&
        (f === 'tocando_no_cliente' ||
          f === 'conectando' ||
          f === 'em_andamento' ||
          (f === 'chamando' &&
            agora - this.criadaEm >= CHAMANDO_VIRA_TOCANDO_MS))
      ) {
        this.estado = 'tocando_no_cliente';
        eventos.push(this.evento('ligacao.tocando_no_cliente', {}));
      }
      if (
        this.estado === 'tocando_no_cliente' &&
        (f === 'em_andamento' || foto.conectada)
      ) {
        this.estado = 'em_andamento';
        this.atendidaEm = agora;
        eventos.push(this.evento('ligacao.atendida', { por: 'cliente' }));
      }
      return eventos;
    }
    // RECEBIDA
    if (this.estado === 'tocando') {
      if (f === 'outro_aparelho') {
        this.estado = 'no_celular';
        this.atendidaEm = agora;
        eventos.push(this.evento('ligacao.atendida', { por: 'celular' }));
      } else if (f === 'em_andamento' || foto.conectada) {
        this.estado = 'em_andamento';
        this.atendidaEm = agora;
        eventos.push(this.evento('ligacao.atendida', { por: 'crm' }));
      }
    }
    return eventos;
  }

  /** A chamada sumiu (página recarregou, Chrome caiu, número removido). */
  encerrar(agora: number, foto?: FotoDeChamada): EventoLigacoesWa[] {
    if (this.estado === 'encerrada') return [];
    const atendida = this.atendidaEm !== null;
    const noCelular = this.estado === 'no_celular';
    const motivo = classificarFimWeb({
      direcao: this.direcao,
      atendida,
      porNos: this.porNos,
      resultado: foto?.resultado ?? null,
      falha: foto ? foto.falha : 'sumiu',
      noCelular,
    });
    this.estado = 'encerrada';
    return [
      this.evento('ligacao.encerrada', {
        motivo,
        ...(foto?.resultado ? { motivoOriginal: foto.resultado } : {}),
        atendida,
        duracaoSegundos: atendida
          ? Math.max(0, Math.round((agora - (this.atendidaEm ?? agora)) / 1000))
          : 0,
        noCelular,
      }),
    ];
  }

  /** Encerramento por falha do motor (Chrome caiu, sessão perdida). */
  falhar(agora: number): EventoLigacoesWa[] {
    if (this.estado === 'encerrada') return [];
    const atendida = this.atendidaEm !== null;
    this.estado = 'encerrada';
    return [
      this.evento('ligacao.encerrada', {
        motivo: 'falha' satisfies FimLigacoesWa,
        atendida,
        duracaoSegundos: atendida
          ? Math.max(0, Math.round((agora - (this.atendidaEm ?? agora)) / 1000))
          : 0,
        noCelular: false,
      }),
    ];
  }

  private evento(
    tipo: EventoLigacoesWa['tipo'],
    dados: Record<string, unknown>,
  ): EventoLigacoesWa {
    const e: EventoSemNumero = {
      tipo,
      idChamada: this.idChamada,
      ...(this.ligacaoId ? { ligacaoId: this.ligacaoId } : {}),
      dados,
    };
    return { numeroId: this.numeroId, ...e };
  }
}

/**
 * Código do fim a partir do que a página sabe. `resultado` é o nome do `CallLogResult` do WhatsApp
 * Web (ex.: Connected, Missed, Declined, Canceled, Unavailable, AcceptedElsewhere).
 */
export function classificarFimWeb(e: {
  direcao: Direcao;
  atendida: boolean;
  porNos: AcaoDoCrm;
  resultado: string | null;
  falha: string | null;
  noCelular: boolean;
}): FimLigacoesWa {
  if (e.porNos === 'recusar') return 'recusada_pelo_crm';
  if (e.porNos === 'desligar') return 'encerrada_pelo_atendente';
  if (e.falha && !e.noCelular) return 'falha';
  const r = (e.resultado ?? '').toLowerCase();
  if (!e.atendida && /declin|reject|recus/.test(r)) {
    return e.direcao === 'FEITA'
      ? 'recusada_pelo_cliente'
      : 'recusada_no_celular';
  }
  if (
    !e.atendida &&
    e.direcao === 'FEITA' &&
    /miss|unavail|timeout|noanswer|no_answer/.test(r)
  ) {
    return 'sem_resposta';
  }
  return 'encerrada_pelo_cliente';
}
