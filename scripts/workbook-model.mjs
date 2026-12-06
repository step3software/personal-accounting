import fs from 'node:fs/promises';
import { buildWorkbookModel } from '../lib/workbook-model.mjs';

const [sourcePath, reviewPath, outputPath] = process.argv.slice(2);
const source = JSON.parse(await fs.readFile(sourcePath, 'utf8'));
const review = JSON.parse(await fs.readFile(reviewPath, 'utf8'));
await fs.writeFile(outputPath, JSON.stringify(buildWorkbookModel(source.register, review, source.seedRules || [])));
