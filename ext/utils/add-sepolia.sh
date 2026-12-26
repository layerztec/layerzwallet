#!/bin/bash

FILE="../shared/types/networks.ts"

# The filter is found by its exact text. If that text changed, say so here
# instead of letting the e2e test that needs Sepolia time out.
if ! grep -qF '.filter((network) => network !== NETWORK_SEPOLIA)' "$FILE"; then
  echo "The Sepolia filter was not found in $FILE: update this script" >&2
  exit 1
fi

# Use sed to remove the filter from the line
sed -i.bak 's/\.filter((network) => network !== NETWORK_SEPOLIA)//' "$FILE"

rm "${FILE}.bak"

echo "Added Sepolia network"
