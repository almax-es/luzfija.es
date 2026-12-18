#!/usr/bin/env bash
# Resuelve el commit que tests.yml prueba y, en main, despliega (job `test`, paso `resolve`).
#
# Contexto (10/12/2026): pvpc.yml hizo push con GITHUB_TOKEN y 3 s despues lanzo tests.yml con
# `{"ref":"main"}`. GitHub asocio el run al commit ANTERIOR (github.sha = d92a949), que probo y
# desplego en verde datos sin los precios de manana; c2b7dc1 se quedo sin publicar. Por eso, en
# workflow_dispatch, el checkout pide la rama (refs/heads/main) y este script:
#   1. toma como commit a desplegar el HEAD que ha traido el checkout, no github.sha;
#   2. si el emisor envio `expected_sha`, exige que ese commit este incluido en el HEAD; si aun
#      no lo esta, vuelve a traer la rama unas pocas veces antes de fallar en rojo;
#   3. publica `sha=<commit>` en GITHUB_OUTPUT para que build_pages construya ese mismo commit.
#
# Entorno: EXPECTED_SHA (opcional), GITHUB_REF, GITHUB_SHA, GITHUB_OUTPUT.
# Solo para pruebas: LF_RESOLVE_FETCH_ATTEMPTS y LF_RESOLVE_FETCH_DELAY (segundos).
set -euo pipefail

EXPECTED_SHA="${EXPECTED_SHA:-}"
FETCH_ATTEMPTS="${LF_RESOLVE_FETCH_ATTEMPTS:-3}"
FETCH_DELAY="${LF_RESOLVE_FETCH_DELAY:-10}"

includes_expected() {
  git cat-file -e "${EXPECTED_SHA}^{commit}" 2>/dev/null \
    && git merge-base --is-ancestor "$EXPECTED_SHA" HEAD
}

if [ -n "$EXPECTED_SHA" ]; then
  if ! printf '%s' "$EXPECTED_SHA" | grep -Eq '^[0-9a-f]{40}$'; then
    echo "::error::expected_sha debe ser un SHA completo de 40 caracteres hexadecimales en minuscula."
    exit 1
  fi

  attempt=1
  while ! includes_expected; do
    if [ "$attempt" -gt "$FETCH_ATTEMPTS" ] || [ -z "${GITHUB_REF:-}" ]; then
      echo "::error::La rama ($(git rev-parse HEAD)) no incluye el commit publicado $EXPECTED_SHA. No se prueba ni se despliega un commit anterior."
      exit 1
    fi
    echo "La rama aun no incluye $EXPECTED_SHA; se vuelve a traer $GITHUB_REF (intento $attempt/$FETCH_ATTEMPTS)."
    sleep "$FETCH_DELAY"
    git fetch --no-tags origin "$GITHUB_REF"
    git checkout --quiet --detach FETCH_HEAD
    attempt=$((attempt + 1))
  done
fi

DEPLOY_SHA="$(git rev-parse HEAD)"

if [ -n "${GITHUB_SHA:-}" ] && [ "$GITHUB_SHA" != "$DEPLOY_SHA" ]; then
  echo "::notice::GitHub asocio este run a $GITHUB_SHA; se prueba y se despliega $DEPLOY_SHA, la punta de la rama."
fi

echo "Commit que se prueba y se despliega: $DEPLOY_SHA"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "sha=$DEPLOY_SHA" >> "$GITHUB_OUTPUT"
fi
