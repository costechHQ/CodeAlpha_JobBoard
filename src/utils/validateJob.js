export const JOB_TYPES = ['full-time', 'part-time', 'contract', 'internship'];

const isText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.trim().length <= max;
const isMoney = (value) => Number.isInteger(value) && value >= 0;

// Returns an error message, or null when the job is valid
export function validateJob({ title, company, location, job_type, description, salary_min, salary_max }) {
  if (!isText(title, 150)) return 'title is required (150 characters or fewer)';
  if (!isText(company, 100)) return 'company is required (100 characters or fewer)';
  if (!isText(location, 100)) return 'location is required (100 characters or fewer)';
  if (!JOB_TYPES.includes(job_type)) return `job_type must be one of: ${JOB_TYPES.join(', ')}`;
  if (!isText(description, 10000)) return 'description is required (10000 characters or fewer)';

  // salaries are optional, in whole currency units per year
  if (salary_min != null && !isMoney(salary_min)) return 'salary_min must be a whole number of 0 or more';
  if (salary_max != null && !isMoney(salary_max)) return 'salary_max must be a whole number of 0 or more';
  if (salary_min != null && salary_max != null && salary_min > salary_max) {
    return 'salary_min cannot be more than salary_max';
  }
  return null;
}
