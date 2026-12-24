import pushModule from './calendar-push.cjs';

export const config = { api: { bodyParser: false } };

export default pushModule.createJobHandler();
