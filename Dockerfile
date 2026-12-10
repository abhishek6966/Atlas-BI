# Atlas BI: production image with OCR and PDF tools included.
FROM node:20-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:20-bookworm-slim
# OCR languages beyond English are omitted to keep the image small.
# Add a pack later with: apt-get install tesseract-ocr-deu (and set ATLAS_OCR_LANG).
# Debian bookworm's libheif1 already decodes HEIC (libde265 is built in);
# libheif-examples adds heif-convert, which the image parser uses.
# LibreOffice is not installed. Legacy .doc/.ppt need it on the host, or a .docx/.pptx.
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr tesseract-ocr-eng poppler-utils imagemagick libheif1 libheif-examples \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production PORT=5000 ATLAS_DATA_DIR=/data
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/seed ./seed
VOLUME ["/data"]
EXPOSE 5000
CMD ["node", "dist/index.cjs"]
