export class Command {
  adminOnly = false;

  constructor(database) {
    this.database = database;
  }

  get data() {
    throw new Error(`${this.constructor.name} must define "data"`);
  }

  get helpLines() {
    throw new Error(`${this.constructor.name} must define "helpLines"`);
  }

  async execute(interaction) {
    throw new Error(`${this.constructor.name} must define "execute"`);
  }
}
