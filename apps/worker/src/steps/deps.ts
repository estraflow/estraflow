/** Backend functions the data steps use. Tests replace entries here to run without a database or mail server. */
import { insertRow, findRows, updateRows, saveFile, publicFileUrl, sendMail } from '@estraflow/backend';

export const deps = { insertRow, findRows, updateRows, saveFile, publicFileUrl, sendMail };
export type Deps = typeof deps;
