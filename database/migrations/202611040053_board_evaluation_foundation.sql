-- J03/S1+S2: estrutura das avaliações de banca, controle da janela de avaliação, rascunho e confirmação.
-- Aditiva sobre 024–032 e 045–052. NÃO calcula nota final, resultado, consolidação nem publicação (S3/S4).
-- Decisões de 04/11/2026: a coordenação define início/fim da janela (já em configurar_liberacao_banca); dentro dela a avaliação
-- abre e fecha pelo relógio do servidor; a coordenação pode suspender/encerrar/reabrir com justificativa e auditoria.
-- Decisão 05/11/2026: avaliação configurável pela coordenação. Modelos versionados com critérios (nota máxima e peso),
-- equação da nota do avaliador (c1..cN), equação da nota final (orientador/especialista/terceiro), casas decimais e
-- arredondamento; botão de teste usa o mesmo cálculo do servidor. A banca recebe uma cópia, travada ao publicar a rubrica.
-- A liberação existente não exige modelo (fluxo atual preservado); as RPCs de avaliação recusam (BANCA_MODELO_NAO_DEFINIDO).
-- Resultado (aprovado/reprovado), consolidação e publicação continuam fora (S3/S4).
-- Notas, comentários e pareceres NUNCA vão para a auditoria (apenas contagens e identificadores).
-- Um avaliador só enxerga a própria avaliação. No andamento a coordenação vê só estados; notas, pelo resultado (S3).
-- Revisão independente 06/11: precisão antes do truncamento, pesos como variáveis (p1..pN), mediap()/mediana() que
-- ignoram ausentes, validação por amostragem (inclui ausências) e cálculo seguro em tempo de execução.
BEGIN;

DO $$ BEGIN
 IF to_regprocedure('sgtca.autorizar_acesso_banca(uuid,text)') IS NULL
 OR to_regprocedure('sgtca.configurar_rubrica_banca(uuid,integer,jsonb,text)') IS NULL
 OR to_regprocedure('sgtca._registrar_evento(uuid,text,text,uuid,jsonb)') IS NULL
 OR to_regclass('sgtca.criterios_rubrica_banca') IS NULL
 THEN RAISE EXCEPTION 'BASELINE_AUSENTE'; END IF;
END $$;

-- 1. Motor de equações (gramática fechada, sem eval; separador de argumentos ';' porque a vírgula é decimal).
CREATE FUNCTION sgtca._compilar_equacao(p_texto text, p_variaveis text[]) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 s text; n integer; i integer:=1; ch text; tok text; prev text:='inicio';
 tipos text[]:=ARRAY[]::text[]; vals text[]:=ARRAY[]::text[];
 saida jsonb:='[]'::jsonb; pilha jsonb:='[]'::jsonb; topo jsonb; aridade integer[]:=ARRAY[]::integer[]; profundidade integer:=0;
 prec jsonb:='{"+":1,"-":1,"*":2,"/":2,"neg":3}'::jsonb; k integer; usadas text[]:=ARRAY[]::text[]; altura integer:=0;
BEGIN
 IF p_texto IS NULL OR char_length(p_texto) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_TAMANHO'; END IF;
 s:=lower(p_texto); n:=char_length(s);
 -- 1. Tokens.
 WHILE i<=n LOOP
  ch:=substr(s,i,1);
  IF ch IN (' ',E'\t',E'\n',E'\r') THEN i:=i+1; CONTINUE; END IF;
  IF ch ~ '[0-9.,]' THEN
   tok:=substring(substr(s,i) FROM '^[0-9]+(?:[.,][0-9]{1,4})?');
   IF tok IS NULL OR substr(s,i+char_length(tok),1) ~ '[0-9.,]' THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_NUMERO'; END IF;
   tipos:=array_append(tipos,'num'::text); vals:=vals||replace(tok,',','.'); i:=i+char_length(tok);
  ELSIF ch ~ '[a-z_]' THEN
   tok:=substring(substr(s,i) FROM '^[a-z_][a-z0-9_]*');
   IF tok IN ('min','max','media','mediap','mediana') THEN tipos:=array_append(tipos,'fun'::text); ELSE tipos:=array_append(tipos,'var'::text); END IF;
   vals:=vals||tok; i:=i+char_length(tok);
  ELSIF ch IN ('+','-','*','/','(',')',';') THEN
   tipos:=tipos||(CASE ch WHEN '(' THEN 'abre' WHEN ')' THEN 'fecha' WHEN ';' THEN 'sep' ELSE 'op' END); vals:=vals||ch; i:=i+1;
  ELSE RAISE EXCEPTION 'EQUACAO_INVALIDA_CARACTERE' USING DETAIL=ch; END IF;
  IF cardinality(tipos)>200 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_TAMANHO'; END IF;
 END LOOP;
 -- 2. Shunting-yard com validação de sequência (separador de argumentos: ';' — vírgula é decimal no Brasil).
 FOR k IN 1..cardinality(tipos) LOOP
  CASE tipos[k]
  WHEN 'num' THEN
   IF prev IN ('num','var','fecha') THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEQUENCIA'; END IF;
   saida:=saida||jsonb_build_array(jsonb_build_object('t','n','v',vals[k]::numeric)); prev:='num';
  WHEN 'var' THEN
   IF prev IN ('num','var','fecha') THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEQUENCIA'; END IF;
   IF NOT (vals[k]=ANY(p_variaveis)) THEN RAISE EXCEPTION 'EQUACAO_VARIAVEL_DESCONHECIDA' USING DETAIL=vals[k]; END IF;
   saida:=saida||jsonb_build_array(jsonb_build_object('t','v','v',vals[k])); usadas:=usadas||vals[k]; prev:='var';
  WHEN 'fun' THEN
   IF prev IN ('num','var','fecha') OR k=cardinality(tipos) OR tipos[k+1]<>'abre' THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_FUNCAO'; END IF;
   pilha:=pilha||jsonb_build_array(jsonb_build_object('t','f','v',vals[k])); prev:='fun';
  WHEN 'abre' THEN
   IF prev IN ('num','var','fecha') THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEQUENCIA'; END IF;
   pilha:=pilha||jsonb_build_array(jsonb_build_object('t','(','f',prev='fun')); aridade:=aridade||1; profundidade:=profundidade+1;
   IF profundidade>20 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_PROFUNDIDADE'; END IF; prev:='abre';
  WHEN 'sep' THEN
   IF prev NOT IN ('num','var','fecha') THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEQUENCIA'; END IF;
   LOOP
    IF jsonb_array_length(pilha)=0 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEPARADOR'; END IF;
    topo:=pilha->-1; EXIT WHEN topo->>'t'='(';
    saida:=saida||jsonb_build_array(topo); pilha:=pilha-(-1);
   END LOOP;
   IF (topo->>'f')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEPARADOR'; END IF;
   aridade[cardinality(aridade)]:=aridade[cardinality(aridade)]+1;
   IF aridade[cardinality(aridade)]>20 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_ARGUMENTOS'; END IF; prev:='sep';
  WHEN 'fecha' THEN
   IF prev NOT IN ('num','var','fecha') THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEQUENCIA'; END IF;
   LOOP
    IF jsonb_array_length(pilha)=0 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_PARENTESES'; END IF;
    topo:=pilha->-1; pilha:=pilha-(-1); EXIT WHEN topo->>'t'='(';
    saida:=saida||jsonb_build_array(topo);
   END LOOP;
   IF (topo->>'f')::boolean THEN
    -- mediap(valor;peso;valor;peso;...) exige pares.
    IF (pilha->-1)->>'v'='mediap' AND aridade[cardinality(aridade)]%2<>0 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_ARGUMENTOS'; END IF;
    saida:=saida||jsonb_build_array(jsonb_build_object('t','f','v',(pilha->-1)->>'v','a',aridade[cardinality(aridade)])); pilha:=pilha-(-1);
   ELSIF aridade[cardinality(aridade)]<>1 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_SEPARADOR';
   END IF;
   aridade:=aridade[1:cardinality(aridade)-1]; profundidade:=profundidade-1; prev:='fecha';
  WHEN 'op' THEN
   IF vals[k]='-' AND prev IN ('inicio','abre','sep','op') THEN tok:='neg';
   ELSIF vals[k]='+' AND prev IN ('inicio','abre','sep') THEN CONTINUE; -- mais unário é neutro
   ELSIF prev IN ('num','var','fecha') THEN tok:=vals[k];
   ELSE RAISE EXCEPTION 'EQUACAO_INVALIDA_SEQUENCIA'; END IF;
   WHILE jsonb_array_length(pilha)>0 AND (pilha->-1)->>'t'='o' AND tok<>'neg'
     AND (prec->>((pilha->-1)->>'v'))::int>=(prec->>tok)::int LOOP
    saida:=saida||jsonb_build_array(pilha->-1); pilha:=pilha-(-1);
   END LOOP;
   pilha:=pilha||jsonb_build_array(jsonb_build_object('t','o','v',tok)); prev:='op';
  END CASE;
 END LOOP;
 IF prev NOT IN ('num','var','fecha') THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_FINAL'; END IF;
 WHILE jsonb_array_length(pilha)>0 LOOP
  topo:=pilha->-1; pilha:=pilha-(-1);
  IF topo->>'t' IN ('(','f') THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_PARENTESES'; END IF;
  saida:=saida||jsonb_build_array(topo);
 END LOOP;
 -- 3. Verificação estrutural da RPN (cada passo deixa a pilha coerente; resultado único).
 FOR k IN 0..jsonb_array_length(saida)-1 LOOP
  topo:=saida->k;
  IF topo->>'t' IN ('n','v') THEN altura:=altura+1;
  ELSIF topo->>'t'='o' THEN altura:=altura-(CASE WHEN topo->>'v'='neg' THEN 0 ELSE 1 END);
  ELSE altura:=altura-(topo->>'a')::int+1; END IF;
  IF altura<1 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_ESTRUTURA'; END IF;
 END LOOP;
 IF altura<>1 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA_ESTRUTURA'; END IF;
 RETURN jsonb_build_object('rpn',saida,'variaveis',(SELECT COALESCE(jsonb_agg(DISTINCT u),'[]'::jsonb) FROM unnest(usadas) u));
END $$;

-- Avalia RPN compilada. p_valores: objeto {variavel: número}. Toda variável usada precisa ter valor.
CREATE FUNCTION sgtca._avaliar_equacao(p_compilada jsonb, p_valores jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE pilha numeric[]:=ARRAY[]::numeric[]; t jsonb; a numeric; b numeric; k integer; m integer; i integer; args numeric[]; r numeric;
BEGIN
 IF p_compilada IS NULL OR jsonb_typeof(p_compilada->'rpn')<>'array' THEN RAISE EXCEPTION 'EQUACAO_INVALIDA'; END IF;
 FOR k IN 0..jsonb_array_length(p_compilada->'rpn')-1 LOOP
  t:=(p_compilada->'rpn')->k;
  IF t->>'t'='n' THEN pilha:=pilha||(t->>'v')::numeric;
  ELSIF t->>'t'='v' THEN
   -- JSON null = valor ausente (ex.: avaliador ausente/impedido): só min(), max() e media() o aceitam, ignorando-o.
   IF jsonb_typeof(p_valores->(t->>'v'))='null' THEN pilha:=array_append(pilha,NULL::numeric);
   ELSIF jsonb_typeof(p_valores->(t->>'v'))<>'number' THEN RAISE EXCEPTION 'EQUACAO_VALOR_AUSENTE' USING DETAIL=t->>'v';
   ELSE pilha:=pilha||(p_valores->>(t->>'v'))::numeric; END IF;
  ELSIF t->>'t'='o' AND t->>'v'='neg' THEN
   IF pilha[cardinality(pilha)] IS NULL THEN RAISE EXCEPTION 'EQUACAO_VALOR_AUSENTE'; END IF;
   pilha[cardinality(pilha)]:=-pilha[cardinality(pilha)];
  ELSIF t->>'t'='o' THEN
   b:=pilha[cardinality(pilha)]; a:=pilha[cardinality(pilha)-1]; pilha:=pilha[1:cardinality(pilha)-2];
   IF a IS NULL OR b IS NULL THEN RAISE EXCEPTION 'EQUACAO_VALOR_AUSENTE'; END IF;
   IF t->>'v'='/' AND b=0 THEN RAISE EXCEPTION 'EQUACAO_DIVISAO_ZERO'; END IF;
   r:=CASE t->>'v' WHEN '+' THEN a+b WHEN '-' THEN a-b WHEN '*' THEN round(a*b,20) ELSE round(a/b,20) END;
   IF abs(r)>1e9 THEN RAISE EXCEPTION 'EQUACAO_FORA_DE_FAIXA'; END IF;
   pilha:=pilha||r;
  ELSE
   m:=(t->>'a')::int; args:=pilha[cardinality(pilha)-m+1:cardinality(pilha)]; pilha:=pilha[1:cardinality(pilha)-m];
   IF t->>'v'='mediap' THEN
    -- Média ponderada ignorando valores ausentes: pares (valor;peso); peso não pode faltar nem ser negativo.
    a:=0; b:=0;
    FOR i IN 1..m/2 LOOP
     IF args[2*i] IS NULL OR args[2*i]<0 THEN RAISE EXCEPTION 'EQUACAO_PESO_INVALIDO'; END IF;
     IF args[2*i-1] IS NOT NULL THEN a:=a+args[2*i-1]*args[2*i]; b:=b+args[2*i]; END IF;
    END LOOP;
    IF NOT EXISTS(SELECT 1 FROM generate_series(1,m/2) g WHERE args[2*g-1] IS NOT NULL) THEN RAISE EXCEPTION 'EQUACAO_VALOR_AUSENTE'; END IF;
    IF b=0 THEN RAISE EXCEPTION 'EQUACAO_DIVISAO_ZERO'; END IF;
    r:=round(a/b,20);
   ELSE
    IF NOT EXISTS(SELECT 1 FROM unnest(args) x WHERE x IS NOT NULL) THEN RAISE EXCEPTION 'EQUACAO_VALOR_AUSENTE'; END IF;
    r:=CASE t->>'v' WHEN 'min' THEN (SELECT min(x) FROM unnest(args) x) WHEN 'max' THEN (SELECT max(x) FROM unnest(args) x)
         WHEN 'mediana' THEN round((SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY x)::numeric FROM unnest(args) x WHERE x IS NOT NULL),20)
         ELSE round((SELECT avg(x) FROM unnest(args) x),20) END;
   END IF;
   IF abs(r)>1e9 THEN RAISE EXCEPTION 'EQUACAO_FORA_DE_FAIXA'; END IF;
   pilha:=pilha||r;
  END IF;
 END LOOP;
 IF cardinality(pilha)<>1 THEN RAISE EXCEPTION 'EQUACAO_INVALIDA'; END IF;
 IF pilha[1] IS NULL THEN RAISE EXCEPTION 'EQUACAO_VALOR_AUSENTE'; END IF;
 RETURN pilha[1];
END $$;

-- Arredondamento configurado: 0..2 casas; 'proximo' (meio para cima), 'cima', 'baixo' (= sem arredondamento: corta as casas extras, notas são >= 0).
-- Antes de cortar, o valor é normalizado em 8 casas: 7/3*3 = 6,99999999999999999999 vira 7 (revisão independente 06/11).
CREATE FUNCTION sgtca._arredondar_nota(p_valor numeric, p_casas integer, p_modo text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE f numeric;
BEGIN
 IF p_casas IS NULL OR p_casas NOT BETWEEN 0 AND 2 OR p_modo NOT IN ('proximo','cima','baixo') THEN RAISE EXCEPTION 'EQUACAO_ARREDONDAMENTO_INVALIDO'; END IF;
 f:=power(10::numeric,p_casas);
 RETURN CASE p_modo WHEN 'proximo' THEN round(round(p_valor,8),p_casas) WHEN 'cima' THEN ceil(round(p_valor,8)*f)/f ELSE floor(round(p_valor,8)*f)/f END;
END $$;


-- Valores do avaliador: notas c1..cN mais os pesos p1..pN dos critérios (peso ausente = 1).
CREATE FUNCTION sgtca._valores_avaliador(p_modelo jsonb, p_notas jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT COALESCE(p_notas,'{}'::jsonb)||COALESCE((SELECT jsonb_object_agg('p'||(c->>'ordem'),COALESCE((c->>'peso')::numeric,1))
  FROM jsonb_array_elements(p_modelo->'criterios') c),'{}'::jsonb) $$;
-- Cálculo seguro em tempo de execução: NULL se a equação não puder ser calculada ou sair de [0, nota_maxima].
CREATE FUNCTION sgtca._nota_avaliador_segura(p_modelo jsonb, p_notas jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE r numeric;
BEGIN
 r:=sgtca._avaliar_equacao(p_modelo->'rpn_avaliador',sgtca._valores_avaliador(p_modelo,p_notas));
 IF r<0 OR r>(p_modelo->>'nota_maxima')::numeric THEN RETURN NULL; END IF;
 RETURN r;
EXCEPTION WHEN raise_exception THEN RETURN NULL;
END $$;
CREATE FUNCTION sgtca._nota_final_segura(p_modelo jsonb, p_valores jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE r numeric;
BEGIN
 r:=sgtca._avaliar_equacao(p_modelo->'rpn_final',p_valores);
 IF r<0 OR r>(p_modelo->>'nota_maxima')::numeric THEN RETURN NULL; END IF;
 RETURN r;
EXCEPTION WHEN raise_exception THEN RETURN NULL;
END $$;

-- 2. Modelos de avaliação da coordenação (decisão 05/11/2026). Cada salvamento cria uma versão imutável;
-- a anterior fica marcada como substituída. A banca recebe uma CÓPIA (aplicar_modelo_avaliacao_banca).
CREATE TABLE sgtca.modelos_avaliacao (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_familia uuid NOT NULL,
 versao integer NOT NULL CHECK (versao BETWEEN 1 AND 100000),
 nome text NOT NULL CHECK (char_length(nome) BETWEEN 3 AND 120),
 criterios jsonb NOT NULL CHECK (jsonb_typeof(criterios)='array' AND jsonb_array_length(criterios) BETWEEN 1 AND 20),
 equacao_avaliador text NOT NULL CHECK (char_length(equacao_avaliador) BETWEEN 1 AND 500),
 rpn_avaliador jsonb NOT NULL,
 equacao_final text NOT NULL CHECK (char_length(equacao_final) BETWEEN 1 AND 500),
 rpn_final jsonb NOT NULL,
 casas_decimais integer NOT NULL CHECK (casas_decimais BETWEEN 0 AND 2),
 arredondamento text NOT NULL CHECK (arredondamento IN ('proximo','cima','baixo')),
 nota_maxima numeric(8,2) NOT NULL CHECK (nota_maxima>0 AND nota_maxima<=1000),
 substituido boolean NOT NULL DEFAULT false,
 criado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT uq_modelo_familia_versao UNIQUE (id_familia,versao)
);
CREATE UNIQUE INDEX uq_modelo_familia_vigente ON sgtca.modelos_avaliacao(id_familia) WHERE NOT substituido;

-- Cópia do cálculo na banca. Vale só para a versão da rubrica que a criou (rubrica_versao).
CREATE TABLE sgtca.calculo_avaliacao_banca (
 id_banca uuid PRIMARY KEY REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 id_modelo uuid NOT NULL REFERENCES sgtca.modelos_avaliacao(id) ON DELETE RESTRICT,
 rubrica_versao integer NOT NULL CHECK (rubrica_versao>0),
 equacao_avaliador text NOT NULL, rpn_avaliador jsonb NOT NULL,
 equacao_final text NOT NULL, rpn_final jsonb NOT NULL,
 casas_decimais integer NOT NULL CHECK (casas_decimais BETWEEN 0 AND 2),
 arredondamento text NOT NULL CHECK (arredondamento IN ('proximo','cima','baixo')),
 nota_maxima numeric(8,2) NOT NULL CHECK (nota_maxima>0 AND nota_maxima<=1000),
 aplicado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 aplicado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Nota máxima por critério na rubrica da banca (preenchida ao aplicar um modelo; rubricas antigas ficam NULL).
ALTER TABLE sgtca.criterios_rubrica_banca
 ADD COLUMN nota_maxima numeric(8,2) CHECK (nota_maxima IS NULL OR (nota_maxima>0 AND nota_maxima<=1000));

-- Normaliza e valida uma definição de modelo. Recusa equação que não calcule ou saia de [0, nota_maxima] na amostragem.
CREATE FUNCTION sgtca._validar_definicao_modelo(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_crit jsonb:='[]'::jsonb; v_item jsonb; v_nome text; v_desc text; v_max numeric; v_peso numeric; v_nomes text[]:=ARRAY[]::text[];
 v_n integer; v_vars text[]:=ARRAY[]::text[]; v_ra jsonb; v_rf jsonb; v_teto numeric; v_casas integer; v_modo text;
 v_val jsonb; v_r numeric; k integer; j integer; v_pos text[]:=ARRAY['orientador','especialista','terceiro']; v_modelo jsonb; v_msg text;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) x WHERE x NOT IN
   ('nome','criterios','equacao_avaliador','equacao_final','casas_decimais','arredondamento','nota_maxima'))
   OR jsonb_typeof(p->'nome')<>'string' OR jsonb_typeof(p->'criterios')<>'array' OR jsonb_typeof(p->'equacao_avaliador')<>'string'
   OR jsonb_typeof(p->'equacao_final')<>'string' OR jsonb_typeof(p->'casas_decimais')<>'number' OR jsonb_typeof(p->'arredondamento')<>'string'
   OR jsonb_typeof(p->'nota_maxima')<>'number' THEN RAISE EXCEPTION 'MODELO_ENTRADA_INVALIDA'; END IF;
 IF char_length(btrim(p->>'nome')) NOT BETWEEN 3 AND 120 THEN RAISE EXCEPTION 'MODELO_NOME_INVALIDO'; END IF;
 v_n:=jsonb_array_length(p->'criterios');
 IF v_n NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'MODELO_CRITERIOS_INVALIDOS'; END IF;
 v_teto:=(p->>'nota_maxima')::numeric; v_casas:=(p->>'casas_decimais')::numeric; v_modo:=p->>'arredondamento';
 IF v_teto<=0 OR v_teto>1000 OR v_teto<>round(v_teto,2) OR (p->>'casas_decimais')::numeric<>v_casas OR v_casas NOT BETWEEN 0 AND 2
    OR v_modo NOT IN ('proximo','cima','baixo') THEN RAISE EXCEPTION 'MODELO_ESCALA_INVALIDA'; END IF;
 FOR k IN 0..v_n-1 LOOP
  v_item:=(p->'criterios')->k;
  IF jsonb_typeof(v_item)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(v_item) x WHERE x NOT IN ('nome','descricao','nota_maxima','peso'))
     OR jsonb_typeof(v_item->'nome')<>'string' OR jsonb_typeof(v_item->'nota_maxima')<>'number'
     OR (v_item ? 'peso' AND jsonb_typeof(v_item->'peso') NOT IN ('number','null'))
     OR (v_item ? 'descricao' AND jsonb_typeof(v_item->'descricao') NOT IN ('string','null')) THEN RAISE EXCEPTION 'MODELO_CRITERIOS_INVALIDOS'; END IF;
  v_nome:=btrim(v_item->>'nome'); v_desc:=NULLIF(btrim(v_item->>'descricao'),'');
  v_max:=(v_item->>'nota_maxima')::numeric; v_peso:=COALESCE((v_item->>'peso')::numeric,1);
  IF char_length(v_nome) NOT BETWEEN 1 AND 160 OR char_length(COALESCE(v_desc,''))>1000 OR lower(v_nome)=ANY(v_nomes)
     OR v_max<=0 OR v_max>1000 OR v_max<>round(v_max,2) OR v_peso<=0 OR v_peso>1000 OR v_peso<>round(v_peso,2) THEN
   RAISE EXCEPTION 'MODELO_CRITERIOS_INVALIDOS' USING DETAIL=(k+1)::text; END IF;
  v_nomes:=array_append(v_nomes,lower(v_nome)); v_vars:=array_append(v_vars,'c'||(k+1));
  v_crit:=v_crit||jsonb_build_array(jsonb_build_object('ordem',k+1,'variavel','c'||(k+1),'nome',v_nome,'descricao',v_desc,'nota_maxima',v_max,'peso',v_peso));
 END LOOP;
 v_ra:=sgtca._compilar_equacao(p->>'equacao_avaliador',v_vars||(SELECT array_agg('p'||g) FROM generate_series(1,v_n) g));
 v_rf:=sgtca._compilar_equacao(p->>'equacao_final',v_pos);
 v_modelo:=jsonb_build_object('criterios',v_crit,'rpn_avaliador',v_ra,'rpn_final',v_rf,'nota_maxima',v_teto);
 -- Nota do avaliador por amostragem (revisão 06/11): extremos; cada critério de 0 ao máximo em 20 passos com os demais
 -- no meio; e pontos espalhados (sequência determinística). Precisa calcular e ficar em [0, nota máxima] em todos.
 FOR j IN 0..(2*v_n+1)+21*v_n+120 LOOP
  SELECT jsonb_object_agg(c->>'variavel', round(LEAST((c->>'nota_maxima')::numeric, CASE
     WHEN j=0 THEN 0 WHEN j=1 THEN (c->>'nota_maxima')::numeric
     WHEN j<=v_n+1 THEN CASE WHEN (c->>'ordem')::int=j-1 THEN (c->>'nota_maxima')::numeric ELSE 0 END
     WHEN j<=2*v_n+1 THEN CASE WHEN (c->>'ordem')::int=j-v_n-1 THEN 0 ELSE (c->>'nota_maxima')::numeric END
     WHEN j<=2*v_n+1+21*v_n THEN CASE WHEN (c->>'ordem')::int=(j-2*v_n-2)/21+1 THEN (c->>'nota_maxima')::numeric*((j-2*v_n-2)%21)/20
       ELSE (c->>'nota_maxima')::numeric/2 END
     ELSE (c->>'nota_maxima')::numeric*(((j*(0.6180339887+0.4142135623*(c->>'ordem')::int))::numeric)%1) END),v_casas))
   INTO v_val FROM jsonb_array_elements(v_crit) c;
  BEGIN
   v_r:=sgtca._avaliar_equacao(v_ra,sgtca._valores_avaliador(v_modelo,v_val));
  EXCEPTION WHEN raise_exception THEN
   GET STACKED DIAGNOSTICS v_msg=MESSAGE_TEXT;
   RAISE EXCEPTION 'MODELO_EQUACAO_AVALIADOR_INDEFINIDA' USING DETAIL=left(v_val::text,80);
  END;
  IF v_r<0 OR v_r>v_teto THEN RAISE EXCEPTION 'MODELO_EQUACAO_AVALIADOR_FORA_DA_ESCALA' USING DETAIL=left(v_val::text,60)||' = '||round(v_r,4)::text; END IF;
 END LOOP;
 -- Nota final: todas as combinações de membros presentes (o ausente não é substituído) e valores amostrados.
 FOR j IN 1..7 LOOP
  FOR k IN 0..40 LOOP
   v_val:=jsonb_build_object(
    'orientador',CASE WHEN j&1=1 THEN round(v_teto*CASE WHEN k=0 THEN 0 WHEN k=1 THEN 1 ELSE ((k*0.6180339887)::numeric)%1 END,v_casas) END,
    'especialista',CASE WHEN j&2=2 THEN round(v_teto*CASE WHEN k=0 THEN 0 WHEN k=1 THEN 1 ELSE ((k*0.7548776662)::numeric)%1 END,v_casas) END,
    'terceiro',CASE WHEN j&4=4 THEN round(v_teto*CASE WHEN k=0 THEN 0 WHEN k=1 THEN 1 ELSE ((k*0.5698402910)::numeric)%1 END,v_casas) END);
   BEGIN
    v_r:=sgtca._avaliar_equacao(v_rf,v_val);
   EXCEPTION WHEN raise_exception THEN
    GET STACKED DIAGNOSTICS v_msg=MESSAGE_TEXT;
    IF v_msg='EQUACAO_VALOR_AUSENTE' THEN RAISE EXCEPTION 'MODELO_EQUACAO_FINAL_AUSENCIA' USING DETAIL=left(v_val::text,80); END IF;
    RAISE EXCEPTION 'MODELO_EQUACAO_FINAL_INDEFINIDA' USING DETAIL=left(v_val::text,80);
   END;
   IF v_r<0 OR v_r>v_teto THEN RAISE EXCEPTION 'MODELO_EQUACAO_FINAL_FORA_DA_ESCALA' USING DETAIL=left(v_val::text,60)||' = '||round(v_r,4)::text; END IF;
  END LOOP;
 END LOOP;
 RETURN jsonb_build_object('nome',btrim(p->>'nome'),'criterios',v_crit,'equacao_avaliador',btrim(p->>'equacao_avaliador'),'rpn_avaliador',v_ra,
  'equacao_final',btrim(p->>'equacao_final'),'rpn_final',v_rf,'casas_decimais',v_casas,'arredondamento',v_modo,'nota_maxima',v_teto);
END $$;

-- Calcula um caso: {orientador:{c1:..}, especialista:{...}, terceiro:{...}} (ou subconjunto, para nota de um avaliador).
-- A nota do avaliador não é arredondada antes da final; ambas são exibidas com as casas e o arredondamento do modelo.
CREATE FUNCTION sgtca._calcular_caso_avaliacao(p_modelo jsonb, p_caso jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_pos text; v_notas jsonb; v_res jsonb:='{}'::jsonb; v_finais jsonb:='{}'::jsonb; v_r numeric; c jsonb; v_completo boolean:=true;
BEGIN
 IF jsonb_typeof(p_caso)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_caso) x WHERE x NOT IN ('orientador','especialista','terceiro')) THEN
  RAISE EXCEPTION 'MODELO_CASO_INVALIDO'; END IF;
 FOREACH v_pos IN ARRAY ARRAY['orientador','especialista','terceiro'] LOOP
  v_notas:=p_caso->v_pos;
  IF v_notas IS NULL OR jsonb_typeof(v_notas)='null' THEN v_completo:=false; CONTINUE; END IF;
  IF jsonb_typeof(v_notas)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(v_notas) x
     WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_modelo->'criterios') cc WHERE cc->>'variavel'=x)) THEN RAISE EXCEPTION 'MODELO_CASO_INVALIDO'; END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(p_modelo->'criterios') LOOP
   IF jsonb_typeof(v_notas->(c->>'variavel'))<>'number' OR (v_notas->>(c->>'variavel'))::numeric<0
      OR (v_notas->>(c->>'variavel'))::numeric>(c->>'nota_maxima')::numeric THEN
    RAISE EXCEPTION 'MODELO_CASO_NOTA_INVALIDA' USING DETAIL=v_pos||':'||(c->>'variavel'); END IF;
  END LOOP;
  v_r:=sgtca._avaliar_equacao(p_modelo->'rpn_avaliador',sgtca._valores_avaliador(p_modelo,v_notas));
  v_finais:=v_finais||jsonb_build_object(v_pos,v_r);
  v_res:=v_res||jsonb_build_object(v_pos,sgtca._arredondar_nota(v_r,(p_modelo->>'casas_decimais')::int,p_modelo->>'arredondamento'));
 END LOOP;
 IF NOT v_completo THEN RETURN jsonb_build_object('avaliadores',v_res,'nota_final',NULL); END IF;
 v_r:=sgtca._avaliar_equacao(p_modelo->'rpn_final',v_finais);
 RETURN jsonb_build_object('avaliadores',v_res,
  'nota_final',sgtca._arredondar_nota(v_r,(p_modelo->>'casas_decimais')::int,p_modelo->>'arredondamento'));
END $$;

CREATE FUNCTION sgtca._erro_modelo(p_sqlerrm text, p_detail text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('codigo',substring(p_sqlerrm FROM '^[A-Z_]{3,80}$'),'detalhe',left(NULLIF(p_detail,''),80)) $$;

-- Botão "Testar": valida a definição e calcula até 10 casos sem salvar nada.
CREATE FUNCTION sgtca.testar_modelo_avaliacao(p_definicao jsonb, p_casos jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_modelo jsonb; v_saida jsonb:='[]'::jsonb; c jsonb; v_msg text; v_det text;
BEGIN
 PERFORM sgtca.exigir_permissao('banca.gerenciar');
 IF p_casos IS NULL OR jsonb_typeof(p_casos)<>'array' OR jsonb_array_length(p_casos)>10 THEN RAISE EXCEPTION 'MODELO_ENTRADA_INVALIDA'; END IF;
 BEGIN
  v_modelo:=sgtca._validar_definicao_modelo(p_definicao);
 EXCEPTION WHEN raise_exception THEN
  GET STACKED DIAGNOSTICS v_msg=MESSAGE_TEXT, v_det=PG_EXCEPTION_DETAIL;
  RETURN jsonb_build_object('valido',false,'erro',sgtca._erro_modelo(v_msg,v_det),'casos','[]'::jsonb);
 END;
 FOR c IN SELECT value FROM jsonb_array_elements(p_casos) LOOP
  BEGIN
   v_saida:=v_saida||jsonb_build_array(sgtca._calcular_caso_avaliacao(v_modelo,c));
  EXCEPTION WHEN raise_exception THEN
   GET STACKED DIAGNOSTICS v_msg=MESSAGE_TEXT, v_det=PG_EXCEPTION_DETAIL;
   v_saida:=v_saida||jsonb_build_array(jsonb_build_object('erro',sgtca._erro_modelo(v_msg,v_det)));
  END;
 END LOOP;
 RETURN jsonb_build_object('valido',true,'criterios',v_modelo->'criterios','casos',v_saida);
END $$;

CREATE FUNCTION sgtca._dto_modelo_avaliacao(m sgtca.modelos_avaliacao) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('id',m.id,'id_familia',m.id_familia,'versao',m.versao,'nome',m.nome,'criterios',m.criterios,
  'equacao_avaliador',m.equacao_avaliador,'equacao_final',m.equacao_final,'casas_decimais',m.casas_decimais,
  'arredondamento',m.arredondamento,'nota_maxima',m.nota_maxima,'vigente',NOT m.substituido,'criado_em',m.criado_em) $$;

-- Salvar: sem p_id_familia cria um modelo novo; com ele, cria a próxima versão (versão esperada evita sobrescrita).
CREATE FUNCTION sgtca.salvar_modelo_avaliacao(p_id_familia uuid,p_versao_esperada integer,p_definicao jsonb,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_modelo jsonb; v_atual sgtca.modelos_avaliacao; v_novo sgtca.modelos_avaliacao; v_familia uuid; v_versao integer:=1;
BEGIN
 v_ator:=sgtca.exigir_permissao('banca.gerenciar');
 IF p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 OR (p_id_familia IS NULL) <> (p_versao_esperada IS NULL) THEN
  RAISE EXCEPTION 'MODELO_ENTRADA_INVALIDA'; END IF;
 v_modelo:=sgtca._validar_definicao_modelo(p_definicao);
 v_familia:=COALESCE(p_id_familia,pg_catalog.gen_random_uuid());
 PERFORM pg_advisory_xact_lock(hashtextextended('modelo:'||v_familia::text,0));
 IF p_id_familia IS NOT NULL THEN
  SELECT * INTO v_atual FROM sgtca.modelos_avaliacao m WHERE m.id_familia=p_id_familia AND NOT m.substituido FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MODELO_NAO_ENCONTRADO'; END IF;
  IF v_atual.versao<>p_versao_esperada THEN RAISE EXCEPTION 'MODELO_VERSAO_DIVERGENTE'; END IF;
  PERFORM pg_catalog.set_config('sgtca.modelo_substituicao','sim',true);
  UPDATE sgtca.modelos_avaliacao SET substituido=true WHERE id=v_atual.id;
  PERFORM pg_catalog.set_config('sgtca.modelo_substituicao','',true);
  v_versao:=v_atual.versao+1;
 END IF;
 INSERT INTO sgtca.modelos_avaliacao(id_familia,versao,nome,criterios,equacao_avaliador,rpn_avaliador,equacao_final,rpn_final,
   casas_decimais,arredondamento,nota_maxima,criado_por)
 VALUES(v_familia,v_versao,v_modelo->>'nome',v_modelo->'criterios',v_modelo->>'equacao_avaliador',v_modelo->'rpn_avaliador',
   v_modelo->>'equacao_final',v_modelo->'rpn_final',(v_modelo->>'casas_decimais')::int,v_modelo->>'arredondamento',
   (v_modelo->>'nota_maxima')::numeric,v_ator) RETURNING * INTO v_novo;
 PERFORM sgtca._registrar_evento(v_ator,'banca.modelo_avaliacao_salvo','modelo_avaliacao',v_novo.id,
  jsonb_build_object('id_familia',v_familia,'versao',v_versao,'equacao_avaliador',v_novo.equacao_avaliador,
   'equacao_final',v_novo.equacao_final,'casas_decimais',v_novo.casas_decimais,'arredondamento',v_novo.arredondamento,
   'nota_maxima',v_novo.nota_maxima,'quantidade_criterios',jsonb_array_length(v_novo.criterios),'motivo',btrim(p_motivo)));
 RETURN sgtca._dto_modelo_avaliacao(v_novo);
END $$;

CREATE FUNCTION sgtca.listar_modelos_avaliacao(p_incluir_historico boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM sgtca.exigir_permissao('banca.gerenciar');
 RETURN (SELECT COALESCE(jsonb_agg(sgtca._dto_modelo_avaliacao(m) ORDER BY m.nome,m.id_familia,m.versao DESC),'[]'::jsonb)
  FROM (SELECT * FROM sgtca.modelos_avaliacao x WHERE p_incluir_historico IS TRUE OR NOT x.substituido ORDER BY x.criado_em DESC LIMIT 200) m);
END $$;

CREATE FUNCTION sgtca._modelo_avaliacao_imutavel() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'MODELO_IMUTAVEL'; END IF;
 IF NOT (OLD.substituido IS FALSE AND NEW.substituido IS TRUE AND pg_catalog.current_setting('sgtca.modelo_substituicao',true)='sim'
   AND (to_jsonb(NEW)-'substituido')=(to_jsonb(OLD)-'substituido')) THEN RAISE EXCEPTION 'MODELO_IMUTAVEL'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER modelo_avaliacao_imutavel BEFORE UPDATE OR DELETE ON sgtca.modelos_avaliacao FOR EACH ROW EXECUTE FUNCTION sgtca._modelo_avaliacao_imutavel();
CREATE TRIGGER modelo_avaliacao_imutavel_truncate BEFORE TRUNCATE ON sgtca.modelos_avaliacao FOR EACH STATEMENT EXECUTE FUNCTION sgtca._modelo_avaliacao_imutavel();

-- Cópia do cálculo só muda enquanto a rubrica não foi publicada e a avaliação não foi liberada; nunca é apagada.
CREATE FUNCTION sgtca._calculo_banca_guarda() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'BANCA_MODELO_IMUTAVEL'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.bancas_projeto b WHERE b.id=NEW.id_banca AND (b.rubrica_publicada OR b.avaliacao_liberada)) THEN
  RAISE EXCEPTION 'BANCA_MODELO_IMUTAVEL'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER calculo_banca_guarda BEFORE INSERT OR UPDATE OR DELETE ON sgtca.calculo_avaliacao_banca FOR EACH ROW EXECUTE FUNCTION sgtca._calculo_banca_guarda();
CREATE TRIGGER calculo_banca_guarda_truncate BEFORE TRUNCATE ON sgtca.calculo_avaliacao_banca FOR EACH STATEMENT EXECUTE FUNCTION sgtca._calculo_banca_guarda();

-- Aplicar um modelo vigente à banca: grava a rubrica (critérios, pesos, notas máximas) e a cópia do cálculo.
-- Depois a coordenação publica a rubrica pelo fluxo existente (publicar_rubrica_banca).
CREATE FUNCTION sgtca.aplicar_modelo_avaliacao_banca(p_id_banca uuid,p_id_modelo uuid,p_versao_rubrica_esperada integer,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_m sgtca.modelos_avaliacao; v_crit jsonb; r record;
BEGIN
 IF p_id_banca IS NULL OR p_id_modelo IS NULL OR p_versao_rubrica_esperada IS NULL OR p_motivo IS NULL
    OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'MODELO_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO v_m FROM sgtca.modelos_avaliacao m WHERE m.id=p_id_modelo AND NOT m.substituido;
 IF NOT FOUND THEN RAISE EXCEPTION 'MODELO_NAO_ENCONTRADO'; END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('ordem',(c->>'ordem')::int,'nome',c->>'nome','descricao',c->'descricao','peso',(c->>'peso')::numeric)
  ORDER BY (c->>'ordem')::int),'[]'::jsonb) INTO v_crit FROM jsonb_array_elements(v_m.criterios) c;
 -- Reusa a validação, permissão, travas e auditoria da rubrica (029).
 SELECT * INTO r FROM sgtca.configurar_rubrica_banca(p_id_banca,p_versao_rubrica_esperada,v_crit,p_motivo);
 v_ator:=sgtca.exigir_ator();
 UPDATE sgtca.criterios_rubrica_banca cr SET nota_maxima=(c->>'nota_maxima')::numeric
  FROM jsonb_array_elements(v_m.criterios) c WHERE cr.id_banca=p_id_banca AND cr.ordem=(c->>'ordem')::int;
 INSERT INTO sgtca.calculo_avaliacao_banca(id_banca,id_modelo,rubrica_versao,equacao_avaliador,rpn_avaliador,equacao_final,rpn_final,
   casas_decimais,arredondamento,nota_maxima,aplicado_por)
 VALUES(p_id_banca,v_m.id,r.versao,v_m.equacao_avaliador,v_m.rpn_avaliador,v_m.equacao_final,v_m.rpn_final,v_m.casas_decimais,
   v_m.arredondamento,v_m.nota_maxima,v_ator)
 ON CONFLICT (id_banca) DO UPDATE SET id_modelo=EXCLUDED.id_modelo,rubrica_versao=EXCLUDED.rubrica_versao,
   equacao_avaliador=EXCLUDED.equacao_avaliador,rpn_avaliador=EXCLUDED.rpn_avaliador,equacao_final=EXCLUDED.equacao_final,
   rpn_final=EXCLUDED.rpn_final,casas_decimais=EXCLUDED.casas_decimais,arredondamento=EXCLUDED.arredondamento,
   nota_maxima=EXCLUDED.nota_maxima,aplicado_por=EXCLUDED.aplicado_por,aplicado_em=clock_timestamp();
 PERFORM sgtca._registrar_evento(v_ator,'banca.modelo_avaliacao_aplicado','banca',p_id_banca,
  jsonb_build_object('id_modelo',v_m.id,'versao_modelo',v_m.versao,'rubrica_versao',r.versao,'motivo',btrim(p_motivo)));
 RETURN jsonb_build_object('id_banca',p_id_banca,'id_modelo',v_m.id,'rubrica_versao',r.versao,'estado_rubrica','rascunho');
END $$;

-- Modelo efetivo da banca (cópia válida para a rubrica atual, com nota máxima em todos os critérios) ou NULL.
CREATE FUNCTION sgtca._modelo_efetivo_banca(p_id_banca uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('criterios',(SELECT jsonb_agg(jsonb_build_object('ordem',c.ordem,'variavel','c'||c.ordem,'nome',c.nome,
     'descricao',c.descricao,'peso',c.peso,'nota_maxima',c.nota_maxima) ORDER BY c.ordem) FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=b.id),
   'rpn_avaliador',k.rpn_avaliador,'rpn_final',k.rpn_final,'equacao_avaliador',k.equacao_avaliador,'equacao_final',k.equacao_final,
   'casas_decimais',k.casas_decimais,'arredondamento',k.arredondamento,'nota_maxima',k.nota_maxima)
 FROM sgtca.bancas_projeto b JOIN sgtca.calculo_avaliacao_banca k ON k.id_banca=b.id AND k.rubrica_versao=b.rubrica_versao
 WHERE b.id=p_id_banca AND NOT EXISTS(SELECT 1 FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=b.id AND c.nota_maxima IS NULL) $$;

-- 3. Controle da janela na banca.
ALTER TABLE sgtca.bancas_projeto
 ADD COLUMN avaliacao_suspensa boolean NOT NULL DEFAULT false,
 ADD COLUMN avaliacao_encerrada_em timestamptz,
 ADD CONSTRAINT chk_banca_janela_controle CHECK (NOT (avaliacao_suspensa OR avaliacao_encerrada_em IS NOT NULL) OR avaliacao_liberada);

-- 4. Avaliação por membro (uma por banca e membro) e notas por critério.
CREATE TABLE sgtca.avaliacoes_membro_banca (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_banca uuid NOT NULL REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 id_membro uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 posicao text NOT NULL CHECK (posicao IN ('orientador','especialista','terceiro')),
 rubrica_versao integer NOT NULL CHECK (rubrica_versao>0),
 estado text NOT NULL DEFAULT 'rascunho' CHECK (estado IN ('rascunho','confirmada')),
 versao_controle integer NOT NULL DEFAULT 1 CHECK (versao_controle>0),
 parecer text CHECK (parecer IS NULL OR char_length(parecer) BETWEEN 1 AND 5000),
 criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 atualizada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 confirmada_em timestamptz,
 CONSTRAINT uq_avaliacao_membro_banca UNIQUE (id_banca,id_membro),
 CONSTRAINT uq_avaliacao_id_banca UNIQUE (id,id_banca),
 CONSTRAINT chk_avaliacao_confirmacao CHECK ((estado='confirmada') = (confirmada_em IS NOT NULL))
);
CREATE TABLE sgtca.notas_avaliacao_banca (
 id_avaliacao uuid NOT NULL,
 id_banca uuid NOT NULL,
 ordem integer NOT NULL CHECK (ordem BETWEEN 1 AND 20),
 nota numeric(8,2) NOT NULL CHECK (nota>=0),
 comentario text CHECK (comentario IS NULL OR char_length(comentario) BETWEEN 1 AND 1000),
 PRIMARY KEY (id_avaliacao,ordem),
 FOREIGN KEY (id_avaliacao,id_banca) REFERENCES sgtca.avaliacoes_membro_banca(id,id_banca) ON DELETE RESTRICT,
 FOREIGN KEY (id_banca,ordem) REFERENCES sgtca.criterios_rubrica_banca(id_banca,ordem) ON DELETE RESTRICT
);
-- Idempotência de salvar/confirmar. Append-only; o hash impede reaproveitar a chave com outro conteúdo.
CREATE TABLE sgtca.operacoes_avaliacao_banca (
 id_requisicao uuid PRIMARY KEY,
 id_banca uuid NOT NULL REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 id_membro uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 tipo text NOT NULL CHECK (tipo IN ('salvar','confirmar')),
 hash_entrada text NOT NULL CHECK (hash_entrada ~ '^[0-9a-f]{64}$'),
 id_avaliacao uuid NOT NULL REFERENCES sgtca.avaliacoes_membro_banca(id) ON DELETE RESTRICT,
 versao_resultado integer NOT NULL CHECK (versao_resultado>0),
 criada_em timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Ausência/impedimento: o membro não é substituído; a banca segue com os presentes (decisão 05/11/2026).
CREATE TABLE sgtca.ausencias_membro_banca (
 id_banca uuid NOT NULL REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 posicao text NOT NULL CHECK (posicao IN ('orientador','especialista','terceiro')),
 tipo text NOT NULL CHECK (tipo IN ('ausente','impedido')),
 motivo text NOT NULL CHECK (char_length(motivo) BETWEEN 10 AND 1000),
 registrado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 registrado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (id_banca,posicao)
);
-- Alterações da coordenação em avaliação confirmada (valores antigos e novos; só a coordenação consulta).
CREATE TABLE sgtca.historico_avaliacao_banca (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 id_avaliacao uuid NOT NULL REFERENCES sgtca.avaliacoes_membro_banca(id) ON DELETE RESTRICT,
 notas_anteriores jsonb NOT NULL, parecer_anterior text,
 notas_novas jsonb NOT NULL, parecer_novo text,
 motivo text NOT NULL CHECK (char_length(motivo) BETWEEN 10 AND 1000),
 alterado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 alterado_em timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Liberação da nota ao aluno e registro de reprovação/revogação (o processo em si é externo ao sistema).
CREATE TABLE sgtca.resultados_banca (
 id_banca uuid PRIMARY KEY REFERENCES sgtca.bancas_projeto(id) ON DELETE RESTRICT,
 liberado_aluno boolean NOT NULL DEFAULT false,
 liberado_em timestamptz, liberado_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 situacao text CHECK (situacao IS NULL OR situacao IN ('reprovado','revogado')),
 situacao_motivo text CHECK (situacao_motivo IS NULL OR char_length(situacao_motivo) BETWEEN 10 AND 1000),
 situacao_em timestamptz, situacao_por uuid REFERENCES public.usuarios(id) ON DELETE RESTRICT,
 atualizado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT chk_resultado_liberacao CHECK (liberado_aluno = (liberado_em IS NOT NULL)),
 CONSTRAINT chk_resultado_situacao CHECK ((situacao IS NULL) = (situacao_em IS NULL) AND (situacao IS NULL) = (situacao_motivo IS NULL))
);
CREATE FUNCTION sgtca._sem_remocao_resultado() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'AVALIACAO_IMUTAVEL'; END $$;
CREATE TRIGGER historico_avaliacao_append_only BEFORE UPDATE OR DELETE ON sgtca.historico_avaliacao_banca FOR EACH ROW EXECUTE FUNCTION sgtca._sem_remocao_resultado();
CREATE TRIGGER historico_avaliacao_sem_truncate BEFORE TRUNCATE ON sgtca.historico_avaliacao_banca FOR EACH STATEMENT EXECUTE FUNCTION sgtca._sem_remocao_resultado();
CREATE TRIGGER resultado_banca_sem_remocao BEFORE DELETE ON sgtca.resultados_banca FOR EACH ROW EXECUTE FUNCTION sgtca._sem_remocao_resultado();
CREATE TRIGGER resultado_banca_sem_truncate BEFORE TRUNCATE ON sgtca.resultados_banca FOR EACH STATEMENT EXECUTE FUNCTION sgtca._sem_remocao_resultado();
CREATE TRIGGER ausencia_banca_sem_truncate BEFORE TRUNCATE ON sgtca.ausencias_membro_banca FOR EACH STATEMENT EXECUTE FUNCTION sgtca._sem_remocao_resultado();

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['avaliacoes_membro_banca','notas_avaliacao_banca','operacoes_avaliacao_banca','modelos_avaliacao','calculo_avaliacao_banca','ausencias_membro_banca','historico_avaliacao_banca','resultados_banca'] LOOP
  EXECUTE format('ALTER TABLE sgtca.%I OWNER TO sgtca_owner',t);
  EXECUTE format('ALTER TABLE sgtca.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE sgtca.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY %I ON sgtca.%I FOR ALL TO sgtca_owner USING(true) WITH CHECK(true)',t||'_owner',t);
  EXECUTE format('REVOKE ALL ON sgtca.%I FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',t);
 END LOOP;
END $$;

-- 3. Imutabilidade: confirmada nunca muda; nada é removido; operações são append-only.
CREATE FUNCTION sgtca._avaliacao_membro_imutavel() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'AVALIACAO_IMUTAVEL'; END IF;
 IF OLD.estado='confirmada' AND pg_catalog.current_setting('sgtca.avaliacao_alteracao_coordenacao',true) IS DISTINCT FROM 'sim' THEN
  RAISE EXCEPTION 'AVALIACAO_CONFIRMADA_IMUTAVEL'; END IF;
 IF OLD.estado='confirmada' AND NEW.estado<>'confirmada' THEN RAISE EXCEPTION 'AVALIACAO_CONFIRMADA_IMUTAVEL'; END IF;
 IF (NEW.id,NEW.id_banca,NEW.id_membro,NEW.posicao,NEW.rubrica_versao,NEW.criada_em)
    IS DISTINCT FROM (OLD.id,OLD.id_banca,OLD.id_membro,OLD.posicao,OLD.rubrica_versao,OLD.criada_em) THEN
  RAISE EXCEPTION 'AVALIACAO_IDENTIDADE_IMUTAVEL'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER avaliacao_membro_imutavel BEFORE UPDATE OR DELETE ON sgtca.avaliacoes_membro_banca
 FOR EACH ROW EXECUTE FUNCTION sgtca._avaliacao_membro_imutavel();
CREATE TRIGGER avaliacao_membro_imutavel_truncate BEFORE TRUNCATE ON sgtca.avaliacoes_membro_banca
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._avaliacao_membro_imutavel();

CREATE FUNCTION sgtca._nota_avaliacao_imutavel() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_avaliacao uuid; v_estado text;
BEGIN
 IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'AVALIACAO_IMUTAVEL'; END IF;
 v_avaliacao:=CASE WHEN TG_OP='DELETE' THEN OLD.id_avaliacao ELSE NEW.id_avaliacao END;
 SELECT a.estado INTO v_estado FROM sgtca.avaliacoes_membro_banca a WHERE a.id=v_avaliacao;
 IF v_estado IS DISTINCT FROM 'rascunho' AND NOT (v_estado='confirmada'
    AND COALESCE(pg_catalog.current_setting('sgtca.avaliacao_alteracao_coordenacao',true),'')='sim') THEN RAISE EXCEPTION 'AVALIACAO_CONFIRMADA_IMUTAVEL'; END IF;
 IF TG_OP='UPDATE' AND (NEW.id_avaliacao,NEW.id_banca,NEW.ordem) IS DISTINCT FROM (OLD.id_avaliacao,OLD.id_banca,OLD.ordem) THEN
  RAISE EXCEPTION 'AVALIACAO_IDENTIDADE_IMUTAVEL'; END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER nota_avaliacao_imutavel BEFORE INSERT OR UPDATE OR DELETE ON sgtca.notas_avaliacao_banca
 FOR EACH ROW EXECUTE FUNCTION sgtca._nota_avaliacao_imutavel();
CREATE TRIGGER nota_avaliacao_imutavel_truncate BEFORE TRUNCATE ON sgtca.notas_avaliacao_banca
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._nota_avaliacao_imutavel();

CREATE FUNCTION sgtca._operacao_avaliacao_append_only() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'AVALIACAO_OPERACAO_IMUTAVEL'; END $$;
CREATE TRIGGER operacao_avaliacao_append_only BEFORE UPDATE OR DELETE ON sgtca.operacoes_avaliacao_banca
 FOR EACH ROW EXECUTE FUNCTION sgtca._operacao_avaliacao_append_only();
CREATE TRIGGER operacao_avaliacao_append_only_truncate BEFORE TRUNCATE ON sgtca.operacoes_avaliacao_banca
 FOR EACH STATEMENT EXECUTE FUNCTION sgtca._operacao_avaliacao_append_only();

-- 5. Auxiliares internos (sem grant a nenhum papel de runtime).
CREATE FUNCTION sgtca._hash_entrada_avaliacao(p jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p::text,'UTF8')),'hex') $$;

-- Gate de membro para avaliar. Chamar DEPOIS de nada mais: toma os locks na mesma ordem do gate 026
-- (projeto -> estado do projeto -> banca -> membro) e lê o relógio só ao final.
CREATE FUNCTION sgtca._autorizar_avaliacao_banca(p_id_banca uuid)
RETURNS TABLE(id_ator uuid,id_projeto uuid,posicao text,rubrica_versao integer,modelo jsonb,avaliacao_fim timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_orientador uuid; v_banca sgtca.bancas_projeto%ROWTYPE; v_posicao text; v_agora timestamptz; v_modelo jsonb;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 SELECT p.id_professor INTO v_orientador FROM public.projetos_tca p WHERE p.id=v_projeto AND p.status='enviado_banca' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR SHARE;
 IF NOT FOUND OR v_banca.estado IS DISTINCT FROM 'enviada' THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT m.posicao INTO v_posicao FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca AND m.id_usuario=v_ator FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 IF v_posicao='orientador' THEN
  IF v_orientador IS DISTINCT FROM v_ator OR sgtca._possui_permissao(v_ator,'projeto.orientado.acessar',ARRAY['projeto'],ARRAY[v_projeto]) IS NOT TRUE THEN
   RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 ELSIF sgtca._possui_permissao(v_ator,'banca.atribuida.acessar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]) IS NOT TRUE THEN
  RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA';
 END IF;
 IF EXISTS(SELECT 1 FROM sgtca.ausencias_membro_banca x WHERE x.id_banca=p_id_banca AND x.posicao=v_posicao) THEN
  RAISE EXCEPTION 'BANCA_MEMBRO_AUSENTE'; END IF;
 IF v_banca.leitura_liberada IS NOT TRUE THEN RAISE EXCEPTION 'BANCA_LEITURA_NAO_LIBERADA'; END IF;
 PERFORM 1 FROM public.versoes_projeto v WHERE v.id=v_banca.id_versao_congelada AND v.id_projeto=v_projeto
  AND v.congelada_banca IS TRUE AND v.estado='pronto' AND v.inspecao_estado='aprovado' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_VERSAO_INVALIDA'; END IF;
 v_agora:=clock_timestamp();
 IF v_banca.avaliacao_liberada IS NOT TRUE OR v_banca.avaliacao_inicio IS NULL OR v_banca.avaliacao_fim IS NULL
    OR v_agora<v_banca.avaliacao_inicio OR v_agora>=v_banca.avaliacao_fim
    OR v_banca.avaliacao_suspensa IS TRUE OR v_banca.avaliacao_encerrada_em IS NOT NULL THEN
  RAISE EXCEPTION 'BANCA_AVALIACAO_NAO_LIBERADA'; END IF;
 IF v_banca.rubrica_publicada IS NOT TRUE THEN RAISE EXCEPTION 'BANCA_RUBRICA_NAO_PUBLICADA'; END IF;
 v_modelo:=sgtca._modelo_efetivo_banca(p_id_banca);
 IF v_modelo IS NULL THEN RAISE EXCEPTION 'BANCA_MODELO_NAO_DEFINIDO'; END IF;
 RETURN QUERY SELECT v_ator,v_projeto,v_posicao,v_banca.rubrica_versao,v_modelo,v_banca.avaliacao_fim;
END $$;

-- DTO da própria avaliação (somente do membro que chamou; nunca contém identificadores de usuário).
-- Inclui a nota calculada do próprio avaliador quando todos os critérios têm nota (mesma equação do modelo da banca).
CREATE FUNCTION sgtca._dto_avaliacao_membro(p_id_banca uuid,p_id_membro uuid,p_modelo jsonb,p_fim timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_a sgtca.avaliacoes_membro_banca%ROWTYPE; v_notas jsonb; v_valores jsonb; v_calc numeric; v_base jsonb; v_invalido boolean:=false;
BEGIN
 v_base:=jsonb_build_object('criterios',(SELECT jsonb_agg(c-'variavel') FROM jsonb_array_elements(p_modelo->'criterios') c),
  'equacao_avaliador',p_modelo->>'equacao_avaliador','casas_decimais',(p_modelo->>'casas_decimais')::int,
  'nota_maxima',(p_modelo->>'nota_maxima')::numeric,'avaliacao_fim',p_fim);
 SELECT * INTO v_a FROM sgtca.avaliacoes_membro_banca a WHERE a.id_banca=p_id_banca AND a.id_membro=p_id_membro;
 IF NOT FOUND THEN
  RETURN v_base||jsonb_build_object('estado','nao_iniciada','versao_controle',0,'parecer',NULL,'notas','[]'::jsonb,'nota_calculada',NULL,'calculo_invalido',false);
 END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('ordem',n.ordem,'nota',n.nota,'comentario',n.comentario) ORDER BY n.ordem),'[]'::jsonb),
        jsonb_object_agg('c'||n.ordem,n.nota)
  INTO v_notas,v_valores FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=v_a.id;
 IF jsonb_array_length(v_notas)=jsonb_array_length(p_modelo->'criterios') THEN
  v_calc:=sgtca._nota_avaliador_segura(p_modelo,v_valores);
  v_invalido:=v_calc IS NULL;
  v_calc:=sgtca._arredondar_nota(v_calc,(p_modelo->>'casas_decimais')::int,p_modelo->>'arredondamento');
 END IF;
 RETURN v_base||jsonb_build_object('estado',v_a.estado,'versao_controle',v_a.versao_controle,'parecer',v_a.parecer,'notas',v_notas,
  'confirmada_em',v_a.confirmada_em,'nota_calculada',v_calc,'calculo_invalido',v_invalido);
END $$;

-- 6. RPCs do avaliador.
CREATE FUNCTION sgtca.consultar_minha_avaliacao_banca(p_id_banca uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record;
BEGIN
 SELECT * INTO g FROM sgtca._autorizar_avaliacao_banca(p_id_banca);
 RETURN sgtca._dto_avaliacao_membro(p_id_banca,g.id_ator,g.modelo,g.avaliacao_fim);
END $$;

CREATE FUNCTION sgtca.salvar_avaliacao_banca(
 p_id_banca uuid,p_id_requisicao uuid,p_versao_esperada integer,p_parecer text,p_notas jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; v_parecer text; v_hash text; v_op sgtca.operacoes_avaliacao_banca%ROWTYPE; v_a sgtca.avaliacoes_membro_banca%ROWTYPE;
        v_item jsonb; v_ordem integer; v_nota numeric; v_com text; v_vistos integer[]:=ARRAY[]::integer[]; v_n integer:=0;
BEGIN
 IF p_id_banca IS NULL OR p_id_requisicao IS NULL OR p_versao_esperada IS NULL OR p_versao_esperada<0
    OR p_notas IS NULL OR jsonb_typeof(p_notas)<>'array' OR jsonb_array_length(p_notas)>20
    OR (p_parecer IS NOT NULL AND char_length(p_parecer)>5000) THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO g FROM sgtca._autorizar_avaliacao_banca(p_id_banca);
 v_parecer:=NULLIF(btrim(p_parecer),'');
 v_hash:=sgtca._hash_entrada_avaliacao(jsonb_build_object('t','salvar','v',p_versao_esperada,'p',v_parecer,'n',p_notas));
 SELECT * INTO v_op FROM sgtca.operacoes_avaliacao_banca o WHERE o.id_requisicao=p_id_requisicao;
 IF FOUND THEN
  IF v_op.id_banca IS DISTINCT FROM p_id_banca OR v_op.id_membro IS DISTINCT FROM g.id_ator OR v_op.tipo<>'salvar'
     OR v_op.hash_entrada<>v_hash THEN RAISE EXCEPTION 'AVALIACAO_REQUISICAO_CONFLITANTE'; END IF;
  RETURN sgtca._dto_avaliacao_membro(p_id_banca,g.id_ator,g.modelo,g.avaliacao_fim);
 END IF;
 -- Valida todas as notas antes de gravar qualquer coisa.
 FOR v_item IN SELECT e FROM jsonb_array_elements(p_notas) e LOOP
  IF jsonb_typeof(v_item)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(v_item) k WHERE k NOT IN ('ordem','nota','comentario'))
     OR jsonb_typeof(v_item->'ordem')<>'number' OR jsonb_typeof(v_item->'nota')<>'number'
     OR (v_item ? 'comentario' AND jsonb_typeof(v_item->'comentario') NOT IN ('string','null')) THEN
   RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  v_ordem:=(v_item->>'ordem')::numeric; v_nota:=(v_item->>'nota')::numeric;
  IF (v_item->>'ordem')::numeric<>v_ordem OR v_ordem NOT BETWEEN 1 AND 20 OR v_ordem=ANY(v_vistos)
     OR v_nota<0 OR v_nota<>round(v_nota,(g.modelo->>'casas_decimais')::int) THEN RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  v_com:=NULLIF(btrim(v_item->>'comentario'),'');
  IF v_com IS NOT NULL AND char_length(v_com)>1000 THEN RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  PERFORM 1 FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=p_id_banca AND c.ordem=v_ordem AND v_nota<=c.nota_maxima;
  IF NOT FOUND THEN RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  v_vistos:=v_vistos||v_ordem;
 END LOOP;
 SELECT * INTO v_a FROM sgtca.avaliacoes_membro_banca a WHERE a.id_banca=p_id_banca AND a.id_membro=g.id_ator FOR UPDATE;
 IF NOT FOUND THEN
  IF p_versao_esperada<>0 THEN RAISE EXCEPTION 'AVALIACAO_VERSAO_DIVERGENTE'; END IF;
  INSERT INTO sgtca.avaliacoes_membro_banca(id_banca,id_membro,posicao,rubrica_versao,parecer)
   VALUES(p_id_banca,g.id_ator,g.posicao,g.rubrica_versao,v_parecer) RETURNING * INTO v_a;
 ELSE
  IF v_a.estado='confirmada' THEN RAISE EXCEPTION 'AVALIACAO_CONFIRMADA_IMUTAVEL'; END IF;
  IF v_a.versao_controle<>p_versao_esperada THEN RAISE EXCEPTION 'AVALIACAO_VERSAO_DIVERGENTE'; END IF;
  UPDATE sgtca.avaliacoes_membro_banca SET parecer=v_parecer,versao_controle=versao_controle+1,atualizada_em=clock_timestamp()
   WHERE id=v_a.id RETURNING * INTO v_a;
 END IF;
 DELETE FROM sgtca.notas_avaliacao_banca WHERE id_avaliacao=v_a.id;
 FOR v_item IN SELECT e FROM jsonb_array_elements(p_notas) e LOOP
  INSERT INTO sgtca.notas_avaliacao_banca(id_avaliacao,id_banca,ordem,nota,comentario)
   VALUES(v_a.id,p_id_banca,(v_item->>'ordem')::integer,(v_item->>'nota')::numeric,NULLIF(btrim(v_item->>'comentario'),''));
  v_n:=v_n+1;
 END LOOP;
 INSERT INTO sgtca.operacoes_avaliacao_banca(id_requisicao,id_banca,id_membro,tipo,hash_entrada,id_avaliacao,versao_resultado)
  VALUES(p_id_requisicao,p_id_banca,g.id_ator,'salvar',v_hash,v_a.id,v_a.versao_controle);
 PERFORM sgtca._registrar_evento(g.id_ator,'banca.avaliacao_rascunho_salvo','banca',p_id_banca,
  jsonb_build_object('id_avaliacao',v_a.id,'versao',v_a.versao_controle,'quantidade_notas',v_n));
 RETURN sgtca._dto_avaliacao_membro(p_id_banca,g.id_ator,g.modelo,g.avaliacao_fim);
END $$;

CREATE FUNCTION sgtca.confirmar_avaliacao_banca(p_id_banca uuid,p_id_requisicao uuid,p_versao_esperada integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE g record; v_hash text; v_op sgtca.operacoes_avaliacao_banca%ROWTYPE; v_a sgtca.avaliacoes_membro_banca%ROWTYPE; v_criterios integer; v_notas integer;
BEGIN
 IF p_id_banca IS NULL OR p_id_requisicao IS NULL OR p_versao_esperada IS NULL OR p_versao_esperada<1 THEN
  RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 SELECT * INTO g FROM sgtca._autorizar_avaliacao_banca(p_id_banca);
 v_hash:=sgtca._hash_entrada_avaliacao(jsonb_build_object('t','confirmar','v',p_versao_esperada));
 SELECT * INTO v_op FROM sgtca.operacoes_avaliacao_banca o WHERE o.id_requisicao=p_id_requisicao;
 IF FOUND THEN
  IF v_op.id_banca IS DISTINCT FROM p_id_banca OR v_op.id_membro IS DISTINCT FROM g.id_ator OR v_op.tipo<>'confirmar'
     OR v_op.hash_entrada<>v_hash THEN RAISE EXCEPTION 'AVALIACAO_REQUISICAO_CONFLITANTE'; END IF;
  RETURN sgtca._dto_avaliacao_membro(p_id_banca,g.id_ator,g.modelo,g.avaliacao_fim);
 END IF;
 SELECT * INTO v_a FROM sgtca.avaliacoes_membro_banca a WHERE a.id_banca=p_id_banca AND a.id_membro=g.id_ator FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AVALIACAO_NAO_ENCONTRADA'; END IF;
 IF v_a.estado='confirmada' THEN RAISE EXCEPTION 'AVALIACAO_CONFIRMADA_IMUTAVEL'; END IF;
 IF v_a.versao_controle<>p_versao_esperada THEN RAISE EXCEPTION 'AVALIACAO_VERSAO_DIVERGENTE'; END IF;
 SELECT count(*) INTO v_criterios FROM sgtca.criterios_rubrica_banca c WHERE c.id_banca=p_id_banca;
 SELECT count(*) INTO v_notas FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=v_a.id;
 IF v_criterios=0 OR v_notas<>v_criterios THEN RAISE EXCEPTION 'AVALIACAO_INCOMPLETA'; END IF;
 -- A nota do avaliador precisa ser calculável e caber na escala (o modelo pode ter falhado num ponto não amostrado).
 IF sgtca._nota_avaliador_segura(g.modelo,(SELECT jsonb_object_agg('c'||n.ordem,n.nota) FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=v_a.id)) IS NULL THEN
  RAISE EXCEPTION 'AVALIACAO_CALCULO_INVALIDO'; END IF;
 UPDATE sgtca.avaliacoes_membro_banca SET estado='confirmada',confirmada_em=clock_timestamp(),versao_controle=versao_controle+1,
  atualizada_em=clock_timestamp() WHERE id=v_a.id RETURNING * INTO v_a;
 INSERT INTO sgtca.operacoes_avaliacao_banca(id_requisicao,id_banca,id_membro,tipo,hash_entrada,id_avaliacao,versao_resultado)
  VALUES(p_id_requisicao,p_id_banca,g.id_ator,'confirmar',v_hash,v_a.id,v_a.versao_controle);
 PERFORM sgtca._registrar_evento(g.id_ator,'banca.avaliacao_confirmada','banca',p_id_banca,
  jsonb_build_object('id_avaliacao',v_a.id,'versao',v_a.versao_controle,'posicao',v_a.posicao));
 RETURN sgtca._dto_avaliacao_membro(p_id_banca,g.id_ator,g.modelo,g.avaliacao_fim);
END $$;

-- 7. RPCs da coordenação (banca.gerenciar, escopo projeto+banca).
CREATE FUNCTION sgtca._exigir_gestao_avaliacao(p_id_banca uuid,p_para_escrita boolean)
RETURNS sgtca.bancas_projeto LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_banca sgtca.bancas_projeto%ROWTYPE;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 PERFORM 1 FROM public.projetos_tca p WHERE p.id=v_projeto AND p.status='enviado_banca' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 IF p_para_escrita THEN SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR UPDATE;
 ELSE SELECT * INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca FOR SHARE; END IF;
 IF NOT FOUND OR v_banca.estado IS DISTINCT FROM 'enviada' THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 PERFORM sgtca.exigir_permissao('banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]);
 RETURN v_banca;
END $$;

CREATE FUNCTION sgtca.controlar_janela_avaliacao_banca(p_id_banca uuid,p_acao text,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_banca sgtca.bancas_projeto%ROWTYPE; v_suspensa boolean; v_encerrada timestamptz;
BEGIN
 IF p_acao IS NULL OR p_acao NOT IN ('suspender','retomar','encerrar','reabrir')
    OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_ator();
 v_banca:=sgtca._exigir_gestao_avaliacao(p_id_banca,true);
 IF v_banca.avaliacao_liberada IS NOT TRUE THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 v_suspensa:=v_banca.avaliacao_suspensa; v_encerrada:=v_banca.avaliacao_encerrada_em;
 IF p_acao='suspender' THEN
  IF v_suspensa OR v_encerrada IS NOT NULL THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF; v_suspensa:=true;
 ELSIF p_acao='retomar' THEN
  IF NOT v_suspensa THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF; v_suspensa:=false;
 ELSIF p_acao='encerrar' THEN
  IF v_encerrada IS NOT NULL THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF; v_encerrada:=clock_timestamp();
 ELSE
  IF v_encerrada IS NULL THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF; v_encerrada:=NULL;
 END IF;
 UPDATE sgtca.bancas_projeto SET avaliacao_suspensa=v_suspensa,avaliacao_encerrada_em=v_encerrada WHERE id=p_id_banca;
 PERFORM sgtca._registrar_evento(v_ator,'banca.janela_avaliacao_controlada','banca',p_id_banca,
  jsonb_build_object('acao',p_acao,'suspensa_antes',v_banca.avaliacao_suspensa,'suspensa_depois',v_suspensa,
   'encerrada_antes',v_banca.avaliacao_encerrada_em,'encerrada_depois',v_encerrada,'motivo',btrim(p_motivo)));
 RETURN jsonb_build_object('suspensa',v_suspensa,'encerrada_em',v_encerrada);
END $$;

-- Andamento: estado por posição, SEM notas, pareceres ou identificadores de usuário.
CREATE FUNCTION sgtca.consultar_andamento_avaliacoes_banca(p_id_banca uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_banca sgtca.bancas_projeto%ROWTYPE; v_membros jsonb; v_agora timestamptz;
BEGIN
 v_banca:=sgtca._exigir_gestao_avaliacao(p_id_banca,false);
 v_agora:=clock_timestamp();
 SELECT jsonb_agg(jsonb_build_object('posicao',m.posicao,'estado',COALESCE(a.estado,'nao_iniciada'),
   'atualizada_em',a.atualizada_em,'confirmada_em',a.confirmada_em) ORDER BY m.posicao)
  INTO v_membros FROM sgtca.membros_banca m
  LEFT JOIN sgtca.avaliacoes_membro_banca a ON a.id_banca=m.id_banca AND a.id_membro=m.id_usuario
  WHERE m.id_banca=p_id_banca;
 RETURN jsonb_build_object('modelo_definido',sgtca._modelo_efetivo_banca(p_id_banca) IS NOT NULL,'rubrica_publicada',v_banca.rubrica_publicada,
  'janela',jsonb_build_object('liberada',v_banca.avaliacao_liberada,'inicio',v_banca.avaliacao_inicio,'fim',v_banca.avaliacao_fim,
   'suspensa',v_banca.avaliacao_suspensa,'encerrada_em',v_banca.avaliacao_encerrada_em,
   'aberta_agora',(v_banca.avaliacao_liberada AND v_banca.avaliacao_inicio<=v_agora AND v_agora<v_banca.avaliacao_fim
     AND NOT v_banca.avaliacao_suspensa AND v_banca.avaliacao_encerrada_em IS NULL)),
  'membros',COALESCE(v_membros,'[]'::jsonb));
END $$;


-- 7b. Ausência, alteração pela coordenação, resultado, liberação ao aluno e registro de situação (decisões 05/11/2026).

-- Resultado calculado da banca. Membro ausente/impedido entra como ausente (JSON null na equação final);
-- a nota final só existe quando todos os presentes confirmaram. Nunca grava nada.
CREATE FUNCTION sgtca._resultado_banca(p_id_banca uuid, p_incluir_detalhes boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_modelo jsonb; pos text; v_membros jsonb:='[]'::jsonb; v_valores jsonb:='{}'::jsonb; v_completo boolean:=true; v_presentes integer:=0;
 v_aus sgtca.ausencias_membro_banca; v_a sgtca.avaliacoes_membro_banca; v_notas jsonb; v_nv jsonb; v_nota numeric; v_item jsonb; v_final numeric;
 v_erro text; v_existe boolean;
BEGIN
 v_modelo:=sgtca._modelo_efetivo_banca(p_id_banca);
 IF v_modelo IS NULL THEN RETURN jsonb_build_object('modelo_definido',false,'membros','[]'::jsonb,'nota_final',NULL,'completo',false); END IF;
 FOREACH pos IN ARRAY ARRAY['orientador','especialista','terceiro'] LOOP
  v_existe:=EXISTS(SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca AND m.posicao=pos);
  SELECT * INTO v_aus FROM sgtca.ausencias_membro_banca x WHERE x.id_banca=p_id_banca AND x.posicao=pos;
  IF NOT v_existe OR v_aus.id_banca IS NOT NULL THEN
   v_valores:=v_valores||jsonb_build_object(pos,NULL);
   IF v_existe THEN v_membros:=v_membros||jsonb_build_array(jsonb_build_object('posicao',pos,'estado',v_aus.tipo,'nota',NULL)); END IF;
   CONTINUE;
  END IF;
  v_presentes:=v_presentes+1;
  SELECT a.* INTO v_a FROM sgtca.avaliacoes_membro_banca a JOIN sgtca.membros_banca m ON m.id_banca=a.id_banca AND m.id_usuario=a.id_membro
   WHERE a.id_banca=p_id_banca AND m.posicao=pos;
  IF v_a.id IS NULL OR v_a.estado<>'confirmada' THEN
   v_completo:=false; v_valores:=v_valores||jsonb_build_object(pos,NULL);
   v_membros:=v_membros||jsonb_build_array(jsonb_build_object('posicao',pos,'estado',COALESCE(v_a.estado,'nao_iniciada'),'nota',NULL));
   v_a:=NULL; CONTINUE;
  END IF;
  SELECT jsonb_agg(jsonb_build_object('ordem',n.ordem,'nota',n.nota,'comentario',n.comentario) ORDER BY n.ordem), jsonb_object_agg('c'||n.ordem,n.nota)
   INTO v_notas,v_nv FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=v_a.id;
  v_nota:=sgtca._nota_avaliador_segura(v_modelo,v_nv);
  IF v_nota IS NULL THEN v_completo:=false; v_erro:='NOTA_AVALIADOR_INVALIDA'; END IF;
  v_valores:=v_valores||jsonb_build_object(pos,v_nota);
  v_item:=jsonb_build_object('posicao',pos,'estado','confirmada','confirmada_em',v_a.confirmada_em,
   'nota',sgtca._arredondar_nota(v_nota,(v_modelo->>'casas_decimais')::int,v_modelo->>'arredondamento'),
   'alterada_pela_coordenacao',EXISTS(SELECT 1 FROM sgtca.historico_avaliacao_banca h WHERE h.id_avaliacao=v_a.id),'calculo_invalido',v_nota IS NULL);
  IF p_incluir_detalhes THEN v_item:=v_item||jsonb_build_object('notas',v_notas,'parecer',v_a.parecer); END IF;
  v_membros:=v_membros||jsonb_build_array(v_item); v_a:=NULL;
 END LOOP;
 IF v_completo AND v_presentes>0 THEN
  v_final:=sgtca._nota_final_segura(v_modelo,v_valores);
  IF v_final IS NULL THEN v_erro:='NOTA_FINAL_INVALIDA'; END IF;
  v_final:=sgtca._arredondar_nota(v_final,(v_modelo->>'casas_decimais')::int,v_modelo->>'arredondamento');
 END IF;
 RETURN jsonb_build_object('modelo_definido',true,'membros',v_membros,'completo',v_completo AND v_presentes>0,'nota_final',v_final,
  'criterios',(SELECT jsonb_agg(jsonb_build_object('ordem',(c->>'ordem')::int,'nome',c->>'nome','nota_maxima',(c->>'nota_maxima')::numeric)) FROM jsonb_array_elements(v_modelo->'criterios') c),
  'erro_calculo',substring(v_erro FROM '^[A-Z_]{3,80}$'),'nota_maxima',(v_modelo->>'nota_maxima')::numeric,'casas_decimais',(v_modelo->>'casas_decimais')::int);
END $$;

CREATE FUNCTION sgtca.registrar_ausencia_membro_banca(p_id_banca uuid,p_posicao text,p_acao text,p_tipo text,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_banca sgtca.bancas_projeto%ROWTYPE;
BEGIN
 IF p_posicao NOT IN ('orientador','especialista','terceiro') OR p_acao NOT IN ('registrar','cancelar')
    OR (p_acao='registrar' AND (p_tipo IS NULL OR p_tipo NOT IN ('ausente','impedido')))
    OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_ator();
 v_banca:=sgtca._exigir_gestao_avaliacao(p_id_banca,true);
 -- O resultado liberado ao aluno não muda por baixo: a coordenação oculta, altera e libera de novo.
 IF EXISTS(SELECT 1 FROM sgtca.resultados_banca r WHERE r.id_banca=p_id_banca AND r.liberado_aluno) THEN RAISE EXCEPTION 'RESULTADO_LIBERADO_OCULTE_ANTES'; END IF;
 IF NOT EXISTS(SELECT 1 FROM sgtca.membros_banca m WHERE m.id_banca=p_id_banca AND m.posicao=p_posicao) THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.avaliacoes_membro_banca a JOIN sgtca.membros_banca m ON m.id_banca=a.id_banca AND m.id_usuario=a.id_membro
    WHERE a.id_banca=p_id_banca AND m.posicao=p_posicao AND a.estado='confirmada') THEN RAISE EXCEPTION 'AVALIACAO_CONFIRMADA_IMUTAVEL'; END IF;
 IF p_acao='registrar' THEN
  INSERT INTO sgtca.ausencias_membro_banca(id_banca,posicao,tipo,motivo,registrado_por) VALUES(p_id_banca,p_posicao,p_tipo,btrim(p_motivo),v_ator)
  ON CONFLICT (id_banca,posicao) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 ELSE
  DELETE FROM sgtca.ausencias_membro_banca WHERE id_banca=p_id_banca AND posicao=p_posicao;
  IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
 END IF;
 PERFORM sgtca._registrar_evento(v_ator,'banca.ausencia_membro_'||p_acao,'banca',p_id_banca,
  jsonb_build_object('posicao',p_posicao,'tipo',p_tipo,'motivo',btrim(p_motivo)));
 RETURN sgtca._resultado_banca(p_id_banca,false);
END $$;

-- Só a coordenação altera avaliação confirmada. Guarda valores antigos/novos no histórico (sem notas na auditoria geral).
CREATE FUNCTION sgtca.alterar_avaliacao_confirmada_banca(p_id_banca uuid,p_posicao text,p_notas jsonb,p_parecer text,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_banca sgtca.bancas_projeto%ROWTYPE; v_a sgtca.avaliacoes_membro_banca; v_modelo jsonb; v_item jsonb; v_ordem integer; v_nota numeric;
 v_vistos integer[]:=ARRAY[]::integer[]; v_antes jsonb; v_parecer text; v_hist uuid;
BEGIN
 IF p_posicao NOT IN ('orientador','especialista','terceiro') OR p_notas IS NULL OR jsonb_typeof(p_notas)<>'array'
    OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 OR (p_parecer IS NOT NULL AND char_length(p_parecer)>5000) THEN
  RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_ator();
 v_banca:=sgtca._exigir_gestao_avaliacao(p_id_banca,true);
 v_modelo:=sgtca._modelo_efetivo_banca(p_id_banca);
 IF v_modelo IS NULL THEN RAISE EXCEPTION 'BANCA_MODELO_NAO_DEFINIDO'; END IF;
 IF EXISTS(SELECT 1 FROM sgtca.resultados_banca r WHERE r.id_banca=p_id_banca AND r.liberado_aluno) THEN RAISE EXCEPTION 'RESULTADO_LIBERADO_OCULTE_ANTES'; END IF;
 SELECT a.* INTO v_a FROM sgtca.avaliacoes_membro_banca a JOIN sgtca.membros_banca m ON m.id_banca=a.id_banca AND m.id_usuario=a.id_membro
  WHERE a.id_banca=p_id_banca AND m.posicao=p_posicao FOR UPDATE OF a;
 IF NOT FOUND OR v_a.estado<>'confirmada' THEN RAISE EXCEPTION 'AVALIACAO_NAO_ENCONTRADA'; END IF;
 IF jsonb_array_length(p_notas)<>jsonb_array_length(v_modelo->'criterios') THEN RAISE EXCEPTION 'AVALIACAO_INCOMPLETA'; END IF;
 FOR v_item IN SELECT e FROM jsonb_array_elements(p_notas) e LOOP
  IF jsonb_typeof(v_item)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(v_item) k WHERE k NOT IN ('ordem','nota','comentario'))
     OR jsonb_typeof(v_item->'ordem')<>'number' OR jsonb_typeof(v_item->'nota')<>'number'
     OR (v_item ? 'comentario' AND jsonb_typeof(v_item->'comentario') NOT IN ('string','null')) THEN RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  v_ordem:=(v_item->>'ordem')::numeric; v_nota:=(v_item->>'nota')::numeric;
  IF (v_item->>'ordem')::numeric<>v_ordem OR v_ordem=ANY(v_vistos) OR v_nota<0
     OR v_nota<>round(v_nota,(v_modelo->>'casas_decimais')::int) OR char_length(COALESCE(v_item->>'comentario',''))>1000
     OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_modelo->'criterios') c WHERE (c->>'ordem')::int=v_ordem AND v_nota<=(c->>'nota_maxima')::numeric) THEN
   RAISE EXCEPTION 'AVALIACAO_NOTA_INVALIDA'; END IF;
  v_vistos:=v_vistos||v_ordem;
 END LOOP;
 SELECT jsonb_agg(jsonb_build_object('ordem',n.ordem,'nota',n.nota,'comentario',n.comentario) ORDER BY n.ordem) INTO v_antes
  FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=v_a.id;
 v_parecer:=NULLIF(btrim(p_parecer),'');
 PERFORM pg_catalog.set_config('sgtca.avaliacao_alteracao_coordenacao','sim',true);
 DELETE FROM sgtca.notas_avaliacao_banca WHERE id_avaliacao=v_a.id;
 INSERT INTO sgtca.notas_avaliacao_banca(id_avaliacao,id_banca,ordem,nota,comentario)
  -- Sem a chave "comentario", o comentário do avaliador é mantido (a alteração muda notas, não apaga comentários).
  SELECT v_a.id,p_id_banca,(e->>'ordem')::int,(e->>'nota')::numeric,
   CASE WHEN e ? 'comentario' THEN NULLIF(btrim(e->>'comentario'),'')
    ELSE (SELECT x->>'comentario' FROM jsonb_array_elements(COALESCE(v_antes,'[]'::jsonb)) x WHERE (x->>'ordem')::int=(e->>'ordem')::int) END
  FROM jsonb_array_elements(p_notas) e;
 IF sgtca._nota_avaliador_segura(v_modelo,(SELECT jsonb_object_agg('c'||n.ordem,n.nota) FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=v_a.id)) IS NULL THEN
  RAISE EXCEPTION 'AVALIACAO_CALCULO_INVALIDO'; END IF;
 UPDATE sgtca.avaliacoes_membro_banca SET parecer=v_parecer,versao_controle=versao_controle+1,atualizada_em=clock_timestamp() WHERE id=v_a.id;
 PERFORM pg_catalog.set_config('sgtca.avaliacao_alteracao_coordenacao','',true);
 INSERT INTO sgtca.historico_avaliacao_banca(id_avaliacao,notas_anteriores,parecer_anterior,notas_novas,parecer_novo,motivo,alterado_por)
  VALUES(v_a.id,COALESCE(v_antes,'[]'::jsonb),v_a.parecer,
   (SELECT jsonb_agg(jsonb_build_object('ordem',n.ordem,'nota',n.nota,'comentario',n.comentario) ORDER BY n.ordem) FROM sgtca.notas_avaliacao_banca n WHERE n.id_avaliacao=v_a.id),
   v_parecer,btrim(p_motivo),v_ator) RETURNING id INTO v_hist;
 PERFORM sgtca._registrar_evento(v_ator,'banca.avaliacao_alterada_coordenacao','banca',p_id_banca,
  jsonb_build_object('posicao',p_posicao,'id_historico',v_hist,'motivo',btrim(p_motivo)));
 RETURN sgtca._resultado_banca(p_id_banca,true);
END $$;

-- Coordenação: notas assim que entregues (confirmadas), com detalhes por critério e parecer.
-- Orientador do projeto (decisão 06/11/2026): nada antes do dia agendado da banca; a partir desse dia (data local de
-- São Paulo, relógio do servidor) vê as notas confirmadas dos três membros e a nota final. Sem data agendada, nada.
CREATE FUNCTION sgtca.consultar_resultado_banca(p_id_banca uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_projeto uuid; v_prof uuid; v_r sgtca.resultados_banca; v_coord boolean; v_dia timestamptz;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_banca IS NULL THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 SELECT b.id_projeto INTO v_projeto FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
 IF NOT FOUND THEN RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(v_projeto::text,0));
 SELECT p.id_professor INTO v_prof FROM public.projetos_tca p WHERE p.id=v_projeto;
 v_coord:=sgtca._possui_permissao(v_ator,'banca.gerenciar',ARRAY['projeto','banca'],ARRAY[v_projeto,p_id_banca]) IS TRUE;
 IF NOT v_coord AND NOT (v_prof=v_ator AND sgtca._possui_permissao(v_ator,'projeto.orientado.acessar',ARRAY['projeto'],ARRAY[v_projeto]) IS TRUE) THEN
  RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 IF NOT v_coord THEN
  SELECT b.agenda_inicio INTO v_dia FROM sgtca.bancas_projeto b WHERE b.id=p_id_banca;
  IF v_dia IS NULL OR (v_dia AT TIME ZONE 'America/Sao_Paulo')::date>(clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date THEN
   RETURN jsonb_build_object('disponivel',false,'data_banca',v_dia,'pode_gerenciar',false);
  END IF;
 END IF;
 SELECT * INTO v_r FROM sgtca.resultados_banca r WHERE r.id_banca=p_id_banca;
 RETURN jsonb_build_object('disponivel',true)||sgtca._resultado_banca(p_id_banca,true)||jsonb_build_object('liberado_aluno',COALESCE(v_r.liberado_aluno,false),'liberado_em',v_r.liberado_em,
  'situacao',v_r.situacao,'situacao_motivo',CASE WHEN v_coord THEN v_r.situacao_motivo END,'situacao_em',v_r.situacao_em,'pode_gerenciar',v_coord);
END $$;

-- Aluno: só a nota final e a situação, e só depois da liberação pela coordenação.
CREATE FUNCTION sgtca.consultar_meu_resultado_banca(p_id_projeto uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_banca uuid; v_r sgtca.resultados_banca; v_res jsonb;
BEGIN
 v_ator:=sgtca.exigir_ator();
 IF p_id_projeto IS NULL OR NOT EXISTS(SELECT 1 FROM public.projetos_tca p WHERE p.id=p_id_projeto AND p.id_aluno=v_ator) THEN
  RAISE EXCEPTION 'BANCA_NAO_AUTORIZADA'; END IF;
 SELECT b.id INTO v_banca FROM sgtca.bancas_projeto b WHERE b.id_projeto=p_id_projeto;
 SELECT * INTO v_r FROM sgtca.resultados_banca r WHERE r.id_banca=v_banca;
 IF v_banca IS NULL OR v_r.liberado_aluno IS NOT TRUE THEN RETURN jsonb_build_object('liberado',false); END IF;
 v_res:=sgtca._resultado_banca(v_banca,false);
 RETURN jsonb_build_object('liberado',true,'liberado_em',v_r.liberado_em,'nota_final',v_res->'nota_final','nota_maxima',v_res->'nota_maxima',
  'casas_decimais',v_res->'casas_decimais','situacao',v_r.situacao);
END $$;

CREATE FUNCTION sgtca.gerenciar_resultado_banca(p_id_banca uuid,p_acao text,p_motivo text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v_ator uuid; v_banca sgtca.bancas_projeto%ROWTYPE; v_res jsonb; v_r sgtca.resultados_banca;
BEGIN
 IF p_acao NOT IN ('liberar_aluno','ocultar_aluno','registrar_reprovacao','registrar_revogacao','cancelar_situacao')
    OR p_motivo IS NULL OR char_length(btrim(p_motivo)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'AVALIACAO_ENTRADA_INVALIDA'; END IF;
 v_ator:=sgtca.exigir_ator();
 v_banca:=sgtca._exigir_gestao_avaliacao(p_id_banca,true);
 INSERT INTO sgtca.resultados_banca(id_banca) VALUES(p_id_banca) ON CONFLICT (id_banca) DO NOTHING;
 SELECT * INTO v_r FROM sgtca.resultados_banca r WHERE r.id_banca=p_id_banca FOR UPDATE;
 IF p_acao='liberar_aluno' THEN
  v_res:=sgtca._resultado_banca(p_id_banca,false);
  IF v_r.liberado_aluno OR (v_res->'nota_final')='null'::jsonb OR v_res->'nota_final' IS NULL THEN RAISE EXCEPTION 'RESULTADO_NAO_DISPONIVEL'; END IF;
  UPDATE sgtca.resultados_banca SET liberado_aluno=true,liberado_em=clock_timestamp(),liberado_por=v_ator,atualizado_em=clock_timestamp() WHERE id_banca=p_id_banca;
 ELSIF p_acao='ocultar_aluno' THEN
  IF NOT v_r.liberado_aluno THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
  UPDATE sgtca.resultados_banca SET liberado_aluno=false,liberado_em=NULL,liberado_por=NULL,atualizado_em=clock_timestamp() WHERE id_banca=p_id_banca;
 ELSIF p_acao IN ('registrar_reprovacao','registrar_revogacao') THEN
  IF v_r.situacao IS NOT NULL THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
  UPDATE sgtca.resultados_banca SET situacao=CASE p_acao WHEN 'registrar_reprovacao' THEN 'reprovado' ELSE 'revogado' END,
   situacao_motivo=btrim(p_motivo),situacao_em=clock_timestamp(),situacao_por=v_ator,atualizado_em=clock_timestamp() WHERE id_banca=p_id_banca;
 ELSE
  IF v_r.situacao IS NULL THEN RAISE EXCEPTION 'BANCA_ESTADO_INVALIDO'; END IF;
  UPDATE sgtca.resultados_banca SET situacao=NULL,situacao_motivo=NULL,situacao_em=NULL,situacao_por=NULL,atualizado_em=clock_timestamp() WHERE id_banca=p_id_banca;
 END IF;
 PERFORM sgtca._registrar_evento(v_ator,'banca.resultado_'||p_acao,'banca',p_id_banca,jsonb_build_object('motivo',btrim(p_motivo)));
 RETURN sgtca.consultar_resultado_banca(p_id_banca);
END $$;

-- 8. Propriedade e privilégios mínimos.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure::text AS assinatura,p.proname FROM pg_proc p WHERE p.pronamespace='sgtca'::regnamespace
   AND p.proname IN ('_avaliacao_membro_imutavel','_nota_avaliacao_imutavel','_operacao_avaliacao_append_only',
    '_hash_entrada_avaliacao','_autorizar_avaliacao_banca','_dto_avaliacao_membro','_exigir_gestao_avaliacao',
    'consultar_minha_avaliacao_banca','salvar_avaliacao_banca','confirmar_avaliacao_banca',
    'controlar_janela_avaliacao_banca','consultar_andamento_avaliacoes_banca',
    '_compilar_equacao','_avaliar_equacao','_arredondar_nota','_valores_avaliador','_nota_avaliador_segura','_nota_final_segura','_validar_definicao_modelo','_calcular_caso_avaliacao','_erro_modelo',
    'testar_modelo_avaliacao','_dto_modelo_avaliacao','salvar_modelo_avaliacao','listar_modelos_avaliacao','_modelo_avaliacao_imutavel',
    '_calculo_banca_guarda','aplicar_modelo_avaliacao_banca','_modelo_efetivo_banca',
    '_sem_remocao_resultado','_resultado_banca','registrar_ausencia_membro_banca','alterar_avaliacao_confirmada_banca',
    'consultar_resultado_banca','consultar_meu_resultado_banca','gerenciar_resultado_banca') LOOP
  EXECUTE format('ALTER FUNCTION %s OWNER TO sgtca_owner',f.assinatura);
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,sgtca_api,sgtca_document_worker,sgtca_upload_maintenance',f.assinatura);
  IF f.proname IN ('consultar_minha_avaliacao_banca','salvar_avaliacao_banca','confirmar_avaliacao_banca',
    'controlar_janela_avaliacao_banca','consultar_andamento_avaliacoes_banca',
    'testar_modelo_avaliacao','salvar_modelo_avaliacao','listar_modelos_avaliacao','aplicar_modelo_avaliacao_banca',
    'registrar_ausencia_membro_banca','alterar_avaliacao_confirmada_banca','consultar_resultado_banca','consultar_meu_resultado_banca',
    'gerenciar_resultado_banca') THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO sgtca_api',f.assinatura);
  END IF;
 END LOOP;
END $$;
GRANT SELECT,INSERT,UPDATE,DELETE ON sgtca.avaliacoes_membro_banca,sgtca.notas_avaliacao_banca TO sgtca_owner;
GRANT SELECT,INSERT ON sgtca.operacoes_avaliacao_banca TO sgtca_owner;
GRANT SELECT,INSERT,UPDATE ON sgtca.modelos_avaliacao,sgtca.calculo_avaliacao_banca TO sgtca_owner;
GRANT SELECT,INSERT,UPDATE,DELETE ON sgtca.ausencias_membro_banca,sgtca.resultados_banca TO sgtca_owner;
GRANT SELECT,INSERT ON sgtca.historico_avaliacao_banca TO sgtca_owner;

-- 8. Asserção final: nenhum papel de runtime tem acesso direto às novas tabelas; service_role nada.
DO $$ DECLARE v text[]; BEGIN
 SELECT array_agg(c.relname||':'||r) INTO v FROM pg_class c, unnest(ARRAY['anon','authenticated','service_role','sgtca_api','sgtca_document_worker','sgtca_upload_maintenance']) r
  WHERE c.relnamespace='sgtca'::regnamespace AND c.relname IN ('avaliacoes_membro_banca','notas_avaliacao_banca','operacoes_avaliacao_banca','modelos_avaliacao','calculo_avaliacao_banca','ausencias_membro_banca','historico_avaliacao_banca','resultados_banca')
   AND (has_table_privilege(r,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'));
 IF v IS NOT NULL THEN RAISE EXCEPTION 'SGTCA_053_PRIVILEGIO_INDEVIDO' USING DETAIL=array_to_string(v,','); END IF;
END $$;
COMMIT;
