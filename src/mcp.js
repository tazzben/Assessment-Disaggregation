// stdout carries the MCP protocol, so anything logged has to go to stderr.
console.log = console.error;

const fs = require('fs');
const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const settings = require('electron-settings');
const Database = require('./dbo.js');
const csv = require('./readcsv.js');
const output = require('./output.js');
const readTables = require('./readTables.js')();

const TABLE_FILE_COUNT = fs.readdirSync(path.join(__dirname, 'tables')).filter((file) => file.endsWith('csv')).length;

const examInputs = {
  pretest: z.string().describe('Absolute path to the pretest CSV, as exported by the exam software'),
  posttest: z.string().describe('Absolute path to the posttest CSV, as exported by the exam software'),
  assessment_map: z.string().optional().describe('Absolute path to an assessment map CSV. Needed when questions are in a different order on the two exams or have differing numbers of options. Without it, question N is matched to question N.'),
  student_list: z.string().optional().describe('Absolute path to a CSV of student IDs; limits the analysis to those students'),
  question_options: z.number().int().min(2).optional().describe('Answer options per question when no assessment map is given. Defaults to the setting in the app (normally 4). With a map, the map\'s options column is used, or 4 if it has none.'),
  output_csv: z.string().optional().describe('Absolute path of a new .csv file for the full results. Omit it unless the user has said where to save: by default the file is created in the same folder as the posttest. Existing files are never overwritten.')
};

const includeStudents = z.boolean().default(false).describe('Return a row per student, including student IDs. Leave false unless the user has explicitly asked for student-level data in the conversation; the saved CSV already contains these rows.');

const checkInput = (file, label) => {
  if (!path.isAbsolute(file)) throw new Error(`${label} must be an absolute path: ${file}`);
  if (!fs.existsSync(file)) throw new Error(`${label} file not found: ${file}`);
  const stats = fs.statSync(file);
  if (!stats.isFile()) throw new Error(`${label} is not a file: ${file}`);
  if (stats.size === 0) throw new Error(`${label} file is empty: ${file}`);
};

const checkOutput = (file) => {
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.csv') throw new Error('output_csv must be an absolute path ending in .csv');
  if (fs.existsSync(file)) throw new Error(`output_csv already exists and will not be overwritten: ${file}`);
  if (!fs.existsSync(path.dirname(file))) throw new Error(`The folder for output_csv does not exist: ${path.dirname(file)}`);
};

// Saves beside the posttest, numbering the file if earlier results are already there.
const defaultOutput = (posttest, label) => {
  const base = path.join(path.dirname(posttest), `${path.basename(posttest, path.extname(posttest))} - ${label}`);
  let file = `${base}.csv`;
  for (let i = 2; fs.existsSync(file); i++) file = `${base} ${i}.csv`;
  return file;
};

// The CSV readers report a bad format through their callback, but read and parse
// errors are thrown from stream events, where only uncaughtException can see them.
const load = (label, reader) => new Promise((resolve, reject) => {
  const finish = (error) => {
    process.removeListener('uncaughtException', finish);
    if (error) {
      reject(new Error(`Could not read the ${label} file: ${error.message}`));
    } else {
      resolve();
    }
  };
  process.on('uncaughtException', finish);
  reader((success) => finish(success ? null : new Error('it is not in a supported format')));
});

const loadData = async (args) => {
  checkInput(args.pretest, 'pretest');
  checkInput(args.posttest, 'posttest');
  if (args.assessment_map) checkInput(args.assessment_map, 'assessment_map');
  if (args.student_list) checkInput(args.student_list, 'student_list');
  if (args.output_csv) checkOutput(args.output_csv);

  const saved = await settings.get('options');
  const data = new Database();
  try {
    data.setQuestionOptions(args.question_options ?? (Number.isInteger(saved) ? saved : 4));
    await load('pretest', (done) => csv.processExamFile(data, args.pretest, 1, done));
    await load('posttest', (done) => csv.processExamFile(data, args.posttest, 2, done));
    if (args.assessment_map) await load('assessment_map', (done) => csv.readAssessmentFile(data, args.assessment_map, done));
    if (args.student_list) await load('student_list', (done) => csv.readStudentIds(data, args.student_list, done));
    if (data.getNumberOfMatchedStudents() === 0) throw new Error('No student IDs appear in both the pretest and the posttest (and the student list, if given).');
    if (data.getNumberOfMatchedQuestions() === 0) throw new Error('No questions could be matched between the pretest and the posttest.');
  } catch (error) {
    data.db.close();
    throw error;
  }
  return data;
};

// Calls are run one at a time so that an uncaughtException belongs to the call in progress.
let queue = Promise.resolve();

const analyze = (args, label, run) => {
  const job = queue.then(async () => {
    const data = await loadData(args);
    try {
      const file = args.output_csv || defaultOutput(args.posttest, label);
      const rows = await run(data, file).catch((error) => {
        throw new Error(`Could not save the results, so try a different output_csv: ${error.message}`);
      });
      // Summary rows are labelled with text, where data rows have a numeric question or student ID.
      const key = rows.length > 0 && 'Q' in rows[0] ? 'Q' : 'id';
      const isSummary = (row) => typeof row[key] === 'string';
      return {
        matched_students: data.getNumberOfMatchedStudents(),
        matched_questions: data.getNumberOfMatchedQuestions(),
        ...(args.assessment_map ? {} : { question_options: data.getQuestionsOptions() }),
        saved_to: file,
        summary: rows.filter((row) => isSummary(row) && /(Averages|St Dev)$/.test(row[key])),
        rows: rows.filter((row) => !isSummary(row))
      };
    } finally {
      data.db.close();
    }
  });
  queue = job.catch(() => {});
  return job;
};

const reply = (result) => ({
  content: [{ type: 'text', text: JSON.stringify(result) }]
});

const withoutStudents = ({ rows, ...result }) => ({
  ...result,
  note: `${rows.length} student-level rows are in the saved CSV but not shown here.`
});

const measures = 'PL, RL, ZL and NL are the shares of positive (wrong then right), retained (right both times), zero (wrong both times) and negative (right then wrong) learning. Gamma, Mu, Alpha, Flow and GammaGain are adjusted for guessing using the number of answer options: Gamma is positive learning, Mu is prior knowledge, Alpha is negative learning, Flow is Gamma - Alpha and GammaGain is Gamma / (1 - Mu). GammaZero and GammaGainZero are alternative estimates that do not use the number of options. null means the value is undefined.';

const registerTools = (server) => {
  server.registerTool('analyze_questions', {
    title: 'Matched question analysis',
    description: `Compare pretest and posttest exam files and disaggregate learning for each question, using students who took both. Saves the results to a CSV file. ${measures}`,
    inputSchema: examInputs
  }, async (args) => reply(await analyze(args, 'question analysis', (data, file) => output.questionAnalysis(data, file, true))));

  server.registerTool('analyze_students', {
    title: 'Matched student analysis',
    description: `Compare pretest and posttest exam files and disaggregate learning across students. Saves a row per student to a CSV file, but returns averages and standard deviations only, unless include_students is true. ${measures}`,
    inputSchema: {
      ...examInputs,
      by_options: z.boolean().default(false).describe('Split each student\'s results by the number of answer options'),
      include_students: includeStudents
    }
  }, async (args) => {
    const result = await analyze(args, args.by_options ? 'student analysis by options' : 'student analysis', (data, file) => output.studentAnalysis(data, file, !args.by_options, true));
    return reply(args.include_students ? result : withoutStudents(result));
  });

  server.registerTool('unmatched_results', {
    title: 'Raw exam results',
    description: 'Average score on the pretest (Exam1) and posttest (Exam2), by question or by student, without disaggregating learning or adjusting for guessing. Saves the results to a CSV file. Returned results by student are averages and standard deviations only, unless include_students is true.',
    inputSchema: {
      ...examInputs,
      by: z.enum(['question', 'student']).default('question'),
      include_students: includeStudents
    }
  }, async (args) => {
    const byStudent = args.by === 'student';
    const result = await analyze(args, byStudent ? 'unmatched student results' : 'unmatched exam results', (data, file) => (byStudent ? output.unMatchedStudentResults : output.unMatchedExamResults)(data, file, true));
    return reply(byStudent && !args.include_students ? withoutStudents(result) : result);
  });

  server.registerTool('lookup_critical_values', {
    title: 'Critical values',
    description: 'Simulated critical values (CV) for Gamma or GammaGain under the null hypothesis of no learning, by class size and seeded mu, with a 95% interval for mu. From Smith and Wagner (2018) and Smith and White (2021).',
    inputSchema: {
      estimator: z.enum(['Gamma', 'GammaGain']),
      question_options: z.number().int().min(3).max(6),
      class_size: z.number().int().positive().optional().describe('Return only the tabulated class size closest to this')
    }
  }, async ({ estimator, question_options, class_size }) => {
    // The tables are read asynchronously at startup.
    const loaded = () => new Set(readTables().map((row) => row.simulation_type + row.question_options)).size;
    for (let i = 0; i < 100 && loaded() < TABLE_FILE_COUNT; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    let rows = readTables()
      .filter((row) => row.simulation_type === estimator && Number(row.question_options) === question_options)
      .map(({ simulation_type, question_options, ...row }) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)])));
    if (rows.length === 0) throw new Error('The critical value tables could not be read.');
    if (class_size) {
      const sizes = rows.map((row) => row['class size']);
      const closest = sizes.reduce((best, size) => Math.abs(size - class_size) < Math.abs(best - class_size) ? size : best);
      rows = rows.filter((row) => row['class size'] === closest);
    }
    return reply({ estimator, question_options, rows });
  });
};

module.exports = (app) => {
  // Without a listener, Electron shows an error dialog, which would block a headless process.
  process.on('uncaughtException', (error) => console.error(error));
  if (app.dock) app.dock.hide();

  const server = new McpServer({
    name: 'assessment-disaggregation',
    version: app.getVersion()
  }, {
    instructions: 'Analyzes pretest and posttest exam files. Files are read from the user\'s computer by absolute path; if the user has only attached a file to the chat, ask where it is saved. Each analysis creates a CSV file: always tell the user the saved_to path. For a general request to analyze exam files, use analyze_questions.'
  });
  registerTools(server);

  process.stdin.on('end', () => app.quit());
  process.stdin.on('close', () => app.quit());
  server.connect(new StdioServerTransport()).catch((error) => {
    console.error(error);
    app.exit(1);
  });
};
